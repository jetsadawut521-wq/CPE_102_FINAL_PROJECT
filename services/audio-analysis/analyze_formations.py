"""Build a formation timeline from a YouTube dance clip.

Pipeline (formation-v19)
  1. Download the clip and decode frames at TRACK_FPS (no extra frames).
  2. Detect people with a pose model; keep a floor anchor (feet) inside the
     calibrated stage and project it onto a top-down stage plane.
  3. Link detections frame to frame into short, *unambiguous* tracklets.
     When two people get too close to tell apart, the tracklets end instead
     of guessing, so a tracklet always belongs to one person.
  4. Join tracklets into people ("identities") using clothing colour and
     where/when they could plausibly be. Long tracklets are placed first.
     Each identity keeps the same dot (colour/number) for the whole clip.
  5. Fill gaps: a person who disappears at the edge of the frame or stage has
     left (shown as a frozen grey dot until they return); a person hidden in
     the middle of the group is interpolated.
  6. Smooth each person's path and cut the clip into *holds*: stretches where
     everyone stays within a small radius. A new formation is recorded only
     when the group settles into a clearly different layout.
"""
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from collections import Counter
from pathlib import Path

YOLO_POSE_MODEL_URL = "https://github.com/ultralytics/assets/releases/download/v8.4.0/yolo26s-pose.pt"
MAX_DURATION = 900
# Frames per second given to the pose model. 3 fps keeps neighbouring frames
# close enough to follow people without running the model on every frame.
TRACK_FPS = float(os.environ.get("FORMATION_TRACK_FPS", "3"))
POSE_IMAGE_SIZE = int(os.environ.get("FORMATION_IMAGE_SIZE", "640"))
BATCH_SIZE = 4

# Tracking / formation tuning (stage plane is the unit square; the clicked
# floor corners map to 0.08..0.92, so the visible floor is ~0.84 wide).
TRACKLET_GATE = 0.11          # max floor distance per frame step (+ speed term)
TRACKLET_GATE_PER_SECOND = 0.35
TRACKLET_MAX_SKIP = 2         # frames a tracklet may miss before it ends
AMBIGUITY_MARGIN = 0.035      # cost difference below which a match is "too close to call"
LINK_MAX_COST = 0.62
EXIT_MIN_SECONDS = 1.0        # shorter gaps are occlusions, never exits
OCCLUSION_MAX_SECONDS = 10.0
SMOOTH_SECONDS = 1.4
HOLD_RADIUS = 0.07            # everyone within this of their own hold centre
HOLD_MIN_SECONDS = 2.0
MERGE_DISTANCE = 0.13         # consecutive holds closer than this are one formation
GROUP_SHIFT = 0.12            # whole group moving this far = new formation
DEPTH_WEIGHT = 0.6            # front-back is measured less precisely than left-right


def set_stage(root, stage):
    (root / "stage").write_text(stage)


# ---------------------------------------------------------------------------
# Stage geometry
# ---------------------------------------------------------------------------

def stage_projection(corners):
    """Map four clicked floor corners to a normalized top-down stage plane."""
    import numpy as np

    source = np.asarray([[point["x"], point["y"]] for point in corners], dtype=float)
    target = np.asarray([[0.08, 0.08], [0.92, 0.08], [0.92, 0.92], [0.08, 0.92]], dtype=float)
    # A correctly ordered convex quadrilateral is required; otherwise the
    # perspective transform can flip or collapse the floor map.
    edges = np.roll(source, -1, axis=0) - source
    cross = [edges[i, 0] * edges[(i + 1) % 4, 1] - edges[i, 1] * edges[(i + 1) % 4, 0] for i in range(4)]
    area = abs(sum(source[i, 0] * source[(i + 1) % 4, 1] - source[(i + 1) % 4, 0] * source[i, 1]
                   for i in range(4))) * 0.5
    if area < 0.02 or not (all(value > 1e-5 for value in cross) or all(value < -1e-5 for value in cross)):
        raise ValueError("invalid-stage-corners")
    equations = []
    values = []
    for (x, y), (u, v) in zip(source, target):
        equations.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        values.append(u)
        equations.append([0, 0, 0, x, y, 1, -v * x, -v * y])
        values.append(v)
    try:
        matrix = np.linalg.solve(np.asarray(equations), np.asarray(values))
    except np.linalg.LinAlgError as error:
        raise ValueError("invalid-stage-corners") from error
    return np.append(matrix, 1).reshape(3, 3)


def project_point(point, transform):
    import numpy as np

    projected = transform @ np.asarray([point["x"], point["y"], 1.0])
    if abs(projected[2]) < 1e-8:
        return None
    x, y = float(projected[0] / projected[2]), float(projected[1] / projected[2])
    # A bad ankle estimate outside the calibrated quadrilateral can explode
    # under perspective. Reject it and retain the detector-box fallback.
    if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
        return None
    return {"x": x, "y": y}


def project_unbounded(point, transform):
    import numpy as np

    projected = transform @ np.asarray([point["x"], point["y"], 1.0])
    if projected[2] <= 1e-8:
        return None  # behind the camera's horizon
    return float(projected[0] / projected[2]), float(projected[1] / projected[2])


def on_floor(u, v):
    """Is a stage-plane point on (or just around) the marked floor?

    The marked floor spans 0.08..0.92. Be generous at the front (feet often
    leave the bottom of the picture) and at the sides, strict at the back,
    where mirror reflections and people standing by the wall appear.
    """
    return -0.06 <= u <= 1.06 and -0.02 <= v <= 1.3


def floor_position(detection, transform):
    """Stage-plane position of a detection: ankles first, then the box floor edge."""
    for point in (detection, detection.get("fallback")):
        if point is None:
            continue
        projected = project_unbounded(point, transform)
        if projected and on_floor(*projected):
            u, v = projected
            return {"x": min(0.99, max(0.01, u)), "y": min(0.99, max(0.01, v))}
    return None


def point_inside_stage(x, y, corners):
    """Return whether an image-space floor anchor lies in the calibrated stage."""
    vertices = [(float(point["x"]), float(point["y"])) for point in corners]
    crosses = []
    for index, (start_x, start_y) in enumerate(vertices):
        end_x, end_y = vertices[(index + 1) % len(vertices)]
        crosses.append((end_x - start_x) * (y - start_y) - (end_y - start_y) * (x - start_x))
    return all(value >= -1e-6 for value in crosses) or all(value <= 1e-6 for value in crosses)


def is_duplicate_detection(left, right):
    """Reject near-identical boxes without merging dancers at different depths."""
    a_left, a_top, a_right, a_bottom = left["box"]
    b_left, b_top, b_right, b_bottom = right["box"]
    intersection = max(0.0, min(a_right, b_right) - max(a_left, b_left)) * max(
        0.0, min(a_bottom, b_bottom) - max(a_top, b_top))
    area_a = max(0.0, a_right - a_left) * max(0.0, a_bottom - a_top)
    area_b = max(0.0, b_right - b_left) * max(0.0, b_bottom - b_top)
    union = area_a + area_b - intersection
    overlap = intersection / union if union > 0 else 0.0
    anchor_distance = ((left["x"] - right["x"]) ** 2 + (left["y"] - right["y"]) ** 2) ** 0.5
    return overlap >= 0.7 and anchor_distance <= 0.025


# ---------------------------------------------------------------------------
# Download and frames
# ---------------------------------------------------------------------------

def cached_model(filename, url):
    root = Path(os.environ.get("FORMATION_MODEL_CACHE", str(Path.home() / ".cache" / "muverse-audio" / "models")))
    root.mkdir(parents=True, exist_ok=True)
    model = root / filename
    if not model.exists():
        temporary = model.with_suffix(".download")
        with urllib.request.urlopen(url, timeout=15) as response, temporary.open("wb") as destination:
            shutil.copyfileobj(response, destination)
        temporary.replace(model)
    return model


def download_clip(video_id, root):
    set_stage(root, "downloading")
    output = root / "clip.%(ext)s"
    command = [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-progress", "--no-warnings",
               "--ignore-config", *( ["--js-runtimes", "node"] if shutil.which("node") else [] ),
               "--socket-timeout", "15", "--retries", "1", "--extractor-retries", "1", "--fragment-retries", "1",
               "--max-filesize", "250M", "--match-filter", f"duration > 0 & duration <= {MAX_DURATION} & !is_live",
               # Video only (the formation analysis never uses audio). Prefer H.264:
               # AV1/VP9 at the same size can take several times longer to decode on CPU.
               "-f", "bestvideo[height<=480][vcodec^=avc1]/bestvideo[height<=480][ext=mp4]/bestvideo[height<=480]"
                     "/best[height<=480]/best",
               "-o", str(output), f"https://www.youtube.com/watch?v={video_id}"]
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL, timeout=180)
    videos = [path for path in root.glob("clip.*") if path.suffix not in (".part", ".ytdl", ".download")]
    if not videos:
        raise RuntimeError("download-rejected")
    return videos[0]


def extract_frames(video, root):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("tool-missing")
    set_stage(root, "extracting-frames")
    frames = root / "frames"
    frames.mkdir(exist_ok=True)
    subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-i", str(video), "-an", "-vf",
                    f"fps={TRACK_FPS},scale=960:540:force_original_aspect_ratio=decrease", "-q:v", "4",
                    str(frames / "%06d.jpg")], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)
    paths = sorted(frames.glob("*.jpg"))
    if not paths:
        raise RuntimeError("decode-failed")
    return paths


# ---------------------------------------------------------------------------
# Detection (1/3): people in each frame, in the frame's own image coordinates
# ---------------------------------------------------------------------------

def load_pose_model(root):
    """The pose model, converted to OpenVINO when that is installed (about 4x faster on CPU).

    The conversion runs once and is kept next to the downloaded weights. If
    OpenVINO is missing or the conversion fails, the PyTorch model is used.
    Returns (model, batch size, backend name).
    """
    # Never pip-install at runtime or send usage statistics from the worker.
    os.environ.setdefault("YOLO_AUTOINSTALL", "false")
    os.environ.setdefault("YOLO_OFFLINE", "true")
    import torch
    import cv2
    from ultralytics import YOLO
    try:
        from ultralytics.utils import LOGGER, SETTINGS
        SETTINGS.update({"sync": False})
        # stdout carries the analysis result; library logs belong in the worker log.
        for handler in LOGGER.handlers:
            if hasattr(handler, "setStream"):
                handler.setStream(sys.stderr)
    except Exception:
        pass

    requested_threads = int(os.environ.get("FORMATION_THREADS", os.cpu_count() or 1))
    cv2.setNumThreads(max(1, min(2, requested_threads)))
    torch.set_num_threads(max(1, min(8, requested_threads)))
    torch.set_num_interop_threads(1)
    weights = cached_model("yolo26s-pose.pt", YOLO_POSE_MODEL_URL)
    if os.environ.get("FORMATION_OPENVINO", "1") != "0":
        try:
            import openvino  # noqa: F401  (only checks that it is installed)
            # Ultralytics recognises an OpenVINO model by the "_openvino_model" folder suffix.
            folder = weights.with_name(f"{weights.stem}-{POSE_IMAGE_SIZE}_openvino_model")
            if not (folder / f"{weights.stem}.xml").exists():
                set_stage(root, "preparing-model")
                import contextlib
                # Export logs go to stderr: stdout carries the analysis result.
                with contextlib.redirect_stdout(sys.stderr):
                    exported = Path(YOLO(str(weights)).export(format="openvino", imgsz=POSE_IMAGE_SIZE, dynamic=False,
                                                              batch=1, verbose=False))
                shutil.rmtree(folder, ignore_errors=True)
                exported.replace(folder)
            return YOLO(str(folder), task="pose"), 1, "openvino"
        except ImportError:
            pass
        except Exception as error:  # conversion problems must not stop the analysis
            print(f"[formation-pose] OpenVINO unavailable ({error}); using PyTorch", file=sys.stderr, flush=True)
    return YOLO(str(weights)), BATCH_SIZE, "pytorch"


def detect_people(paths, root):
    import numpy as np

    model, batch_size, backend = load_pose_model(root)
    set_stage(root, "tracking-dancers")
    samples = []
    started = time.perf_counter()
    for batch_start in range(0, len(paths), batch_size):
        batch_paths = paths[batch_start:batch_start + batch_size]
        # Crowded choreography often produces overlapping person boxes. A
        # higher NMS IoU keeps adjacent dancers.
        results = model.predict([str(path) for path in batch_paths], imgsz=POSE_IMAGE_SIZE, batch=batch_size,
                                conf=0.2, iou=0.75, max_det=32, device="cpu", verbose=False)
        for offset, result in enumerate(results):
            index = batch_start + offset
            height, width = result.orig_shape
            candidates = []
            if result.boxes is not None and result.keypoints is not None:
                boxes = result.boxes.xyxy.cpu().numpy()
                scores = result.boxes.conf.cpu().numpy()
                keypoints = result.keypoints.xy.cpu().numpy()
                keypoint_scores = result.keypoints.conf
                keypoint_scores = keypoint_scores.cpu().numpy() if keypoint_scores is not None else None
                for detection_index, (box, score, pose) in enumerate(zip(boxes, scores, keypoints)):
                    left_px, top_px, right_px, bottom_px = box
                    left, top = max(0.0, left_px / width), max(0.0, top_px / height)
                    right, bottom = min(1.0, right_px / width), min(1.0, bottom_px / height)
                    if right <= left or bottom <= top:
                        continue
                    box_width, box_height = right - left, bottom - top
                    if box_height < 0.04 or box_width < 0.012:
                        continue
                    confidence = keypoint_scores[detection_index] if keypoint_scores is not None else np.ones(len(pose))

                    def joints(ids, minimum):
                        return [(float(pose[k][0] / width), float(pose[k][1] / height))
                                for k in ids if len(pose) > k and confidence[k] >= minimum]
                    # COCO keypoint order: shoulders 5/6, hips 11/12, ankles 15/16.
                    ankles, hips, shoulders = joints((15, 16), 0.3), joints((11, 12), 0.25), joints((5, 6), 0.3)
                    # Accept ankles only in the lower part of the box: an occluded
                    # dancer is sometimes given a neighbour's ankles or none.
                    ankle_y = sum(p[1] for p in ankles) / len(ankles) if ankles else None
                    ankle_is_plausible = ankle_y is not None and top + box_height * 0.78 <= ankle_y <= bottom + box_height * 0.12
                    if ankle_is_plausible and len(ankles) == 2:
                        anchor_x = (ankles[0][0] + ankles[1][0]) / 2
                    else:
                        anchor_x = sum(p[0] for p in hips) / len(hips) if hips else (left + right) / 2
                    anchor_y = ankle_y if ankle_is_plausible else bottom
                    fallback_x = sum(p[0] for p in hips) / len(hips) if hips else (left + right) / 2
                    candidates.append({"x": anchor_x, "y": anchor_y, "fallback": {"x": fallback_x, "y": bottom},
                                       "score": float(score), "box": (left, top, right, bottom),
                                       "hips": hips, "shoulders": shoulders})
            unique = []
            for candidate in sorted(candidates, key=lambda item: item["score"], reverse=True):
                if not any(is_duplicate_detection(candidate, kept) for kept in unique):
                    unique.append(candidate)
            samples.append({"index": index, "time": index / TRACK_FPS, "detections": unique})
    print(f"[formation-pose] {len(paths)} frames in {time.perf_counter() - started:.1f}s ({backend})", file=sys.stderr, flush=True)
    return samples


# ---------------------------------------------------------------------------
# Detection (2/3): camera movement (zoom / pan) relative to the marked frame
# ---------------------------------------------------------------------------

def _affine_to_matrix(affine):
    import numpy as np

    matrix = np.eye(3)
    matrix[:2] = affine
    return matrix


def measure_camera(paths, samples, reference_index):
    """3x3 matrices mapping each frame's normalized image coords to the reference frame.

    The background (walls, floor marks, lights) is matched between frames with
    people masked out, so a zoom or pan of the camera can be undone and every
    dancer is placed with the floor corners that were marked on one frame.
    """
    import cv2
    import numpy as np

    width = 480
    orb = cv2.ORB_create(nfeatures=700, fastThreshold=12)
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
    features = []
    scale = None
    for path, sample in zip(paths, samples):
        image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if image is None:
            features.append((None, None))
            continue
        height = int(round(image.shape[0] * width / image.shape[1]))
        image = cv2.resize(image, (width, height), interpolation=cv2.INTER_AREA)
        scale = (width, height)
        mask = np.full(image.shape, 255, np.uint8)
        for detection in sample["detections"]:
            left, top, right, bottom = detection["box"]
            pad_x, pad_y = 0.15 * (right - left), 0.05 * (bottom - top)
            mask[max(0, int((top - pad_y) * height)):int(min(1, bottom + pad_y) * height),
                 max(0, int((left - pad_x) * width)):int(min(1, right + pad_x) * width)] = 0
        keypoints, descriptors = orb.detectAndCompute(image, mask)
        features.append((keypoints, descriptors))
    if scale is None:
        return [np.eye(3)] * len(samples), 0
    to_pixels = np.diag([scale[0], scale[1], 1.0])
    to_normal = np.linalg.inv(to_pixels)

    def estimate(a, b):
        """Matrix mapping frame a -> frame b (normalized), and inlier count."""
        (kp_a, des_a), (kp_b, des_b) = features[a], features[b]
        if des_a is None or des_b is None or len(kp_a) < 12 or len(kp_b) < 12:
            return None, 0
        pairs = matcher.knnMatch(des_a, des_b, k=2)
        good = [m for m, *rest in pairs if rest and m.distance < 0.75 * rest[0].distance]
        if len(good) < 12:
            return None, 0
        source = np.float32([kp_a[m.queryIdx].pt for m in good])
        target = np.float32([kp_b[m.trainIdx].pt for m in good])
        affine, inliers = cv2.estimateAffinePartial2D(source, target, method=cv2.RANSAC, ransacReprojThreshold=2.5,
                                                      maxIters=1000, confidence=0.99)
        if affine is None:
            return None, 0
        count = int(inliers.sum())
        if count < 15:
            return None, count
        return to_normal @ _affine_to_matrix(affine) @ to_pixels, count

    def negligible(matrix):
        return np.abs(matrix - np.eye(3)).max() < 0.004

    count = len(samples)
    reference_index = min(max(0, reference_index), count - 1)
    to_reference = [None] * count
    to_reference[reference_index] = np.eye(3)
    moved = 0
    for order in (range(reference_index + 1, count), range(reference_index - 1, -1, -1)):
        for index in order:
            neighbour = index - 1 if index > reference_index else index + 1
            # Re-anchor directly on the reference frame when it is visible
            # enough; otherwise chain through the neighbouring frame.
            # Matching the reference frame directly does not accumulate drift;
            # chaining through the neighbour covers frames that look too different.
            direct, direct_inliers = estimate(index, reference_index)
            if direct is not None and direct_inliers >= 30:
                matrix = direct
            else:
                step, _ = estimate(index, neighbour)
                # Keep small steps: a slow zoom is made of nothing but small steps.
                matrix = to_reference[neighbour] @ (step if step is not None else np.eye(3))
            if negligible(matrix):
                matrix = np.eye(3)
            else:
                moved += 1
            to_reference[index] = matrix
    return to_reference, moved


def transform_point(matrix, x, y):
    u, v, w = matrix @ (x, y, 1.0)
    return u / w, v / w


# ---------------------------------------------------------------------------
# Detection (3/3): clothing colours and position on the stage floor
# ---------------------------------------------------------------------------

def clothing_descriptor(hsv, box, hips, shoulders=()):
    """Colour signature of top, thighs and shins (HSV, robust to lighting).

    Hue is only meaningful for saturated pixels, so dark/grey/white clothing
    is described by brightness bins instead. Three bands separate outfits that
    share a top but differ below (shorts vs trousers, print vs plain).
    """
    import numpy as np

    height, width = hsv.shape[:2]
    left, top, right, bottom = box
    box_height, box_width = bottom - top, right - left
    center = (left + right) / 2
    hip_y = sum(p[1] for p in hips) / len(hips) if hips else top + 0.52 * box_height
    hip_y = min(max(hip_y, top + 0.35 * box_height), top + 0.68 * box_height)
    shoulder_y = sum(p[1] for p in shoulders) / len(shoulders) if shoulders else top + 0.2 * box_height
    shoulder_y = min(max(shoulder_y, top), hip_y - 0.08 * box_height)
    knee_y = hip_y + 0.5 * (bottom - hip_y)

    def describe(y0, y1, half_width):
        x0, x1 = int((center - half_width) * width), int((center + half_width) * width)
        crop = hsv[max(0, int(y0 * height)):max(0, int(y1 * height)), max(0, x0):max(0, x1)].reshape(-1, 3)
        if len(crop) < 12:
            return np.full(16, 1 / 16)
        h, s, v = crop[:, 0].astype(int), crop[:, 1], crop[:, 2]
        colourful = (s >= 60) & (v >= 50)
        hue_bins = np.bincount((h[colourful] * 8) // 180, minlength=8)[:8]
        grey_bins = np.bincount(np.minimum(7, v[~colourful] // 32), minlength=8)[:8]
        histogram = np.concatenate((hue_bins, grey_bins)).astype(float)
        return histogram / max(1.0, histogram.sum())

    return np.concatenate((
        describe(shoulder_y + 0.1 * (hip_y - shoulder_y), hip_y, 0.18 * box_width),
        describe(hip_y + 0.03 * box_height, knee_y, 0.15 * box_width),
        describe(knee_y, bottom - 0.04 * box_height, 0.15 * box_width),
    ))


def appearance_distance(a, b):
    """0 = same colours, 1 = completely different (half L1 per body band, averaged)."""
    import numpy as np

    if a is None or b is None:
        return 0.5
    a, b = np.asarray(a), np.asarray(b)
    bands = len(a) // 16
    return float(np.abs(a - b).sum() / (2 * bands))


def place_people(paths, samples, camera, stage_corners, transform):
    """Clothing descriptor, reference-frame anchor and stage-floor position per detection."""
    import cv2

    set_stage(root_of(paths), "projecting-floor")
    views = []
    for path, sample, matrix in zip(paths, samples, camera):
        image = cv2.imread(str(path))
        hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV) if image is not None else None
        # What part of the reference picture this frame shows (for "out of shot").
        views.append([transform_point(matrix, x, y) for x, y in ((0, 0), (1, 0), (1, 1), (0, 1))])
        placed = []
        for detection in sample["detections"]:
            rx, ry = transform_point(matrix, detection["x"], detection["y"])
            fx, fy = transform_point(matrix, detection["fallback"]["x"], detection["fallback"]["y"])
            # Dancers often step a little past the marked floor edge (and corners
            # are rarely marked perfectly): on_floor() accepts a margin.
            floor = floor_position({"x": rx, "y": ry, "fallback": {"x": fx, "y": fy}}, transform)
            if floor is None:
                continue
            detection["reference"] = (rx, ry)
            detection["floor"] = (floor["x"], floor["y"])
            detection["appearance"] = (clothing_descriptor(hsv, detection["box"], detection["hips"], detection["shoulders"])
                                       if hsv is not None else None)
            placed.append(detection)
        sample["detections"] = placed
        sample["view"] = views[-1]
    return samples


def root_of(paths):
    return Path(paths[0]).parent.parent if paths else Path(".")


def choose_target_count(samples):
    """Number of dancers: the largest count that is seen repeatedly, not a one-off."""
    frame_counts = [len(sample["detections"]) for sample in samples]
    counts = Counter(count for count in frame_counts if count >= 2)
    if not counts:
        return max(frame_counts, default=0)
    supported = set()
    for start in range(max(1, len(frame_counts) - 4)):
        window = Counter(count for count in frame_counts[start:start + 5] if count >= 2)
        supported.update(count for count, frequency in window.items() if frequency >= 3)
    minimum_support = max(3, (len(samples) * 7 + 99) // 100)
    persistent = [count for count in supported if counts[count] >= minimum_support]
    target = max(persistent) if persistent else max(counts, key=lambda count: (counts[count], count))
    print(json.dumps({"formation_counts": dict(sorted(counts.items())), "selected_count": target}),
          file=sys.stderr, flush=True)
    return target


# ---------------------------------------------------------------------------
# Tracklets: short, certain pieces of one person's path
# ---------------------------------------------------------------------------

def _distance(a, b):
    return ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5


def _velocity(observations):
    """Floor velocity (per second) over a few observations; zero if too short."""
    if len(observations) < 2:
        return (0.0, 0.0)
    (a, first), (b, last) = observations[0], observations[-1]
    elapsed = (b - a) / TRACK_FPS
    if elapsed < 0.6:
        return (0.0, 0.0)
    return ((last["floor"][0] - first["floor"][0]) / elapsed, (last["floor"][1] - first["floor"][1]) / elapsed)


def build_tracklets(samples):
    """Link detections between neighbouring frames. Ambiguous links end the tracklet."""
    import numpy as np
    from scipy.optimize import linear_sum_assignment

    active, finished = [], []
    next_id = 0
    for sample_index, sample in enumerate(samples):
        detections = sample["detections"]
        alive = [t for t in active if sample_index - t["last"] <= TRACKLET_MAX_SKIP + 1]
        finished.extend(t for t in active if t not in alive)
        active = alive
        matched_detections = set()
        if active and detections:
            big = 1e3
            costs = np.full((len(active), len(detections)), big)
            for i, track in enumerate(active):
                gap = (sample_index - track["last"]) / TRACK_FPS
                predicted = (track["pos"][0] + track["vel"][0] * gap, track["pos"][1] + track["vel"][1] * gap)
                gate = TRACKLET_GATE + TRACKLET_GATE_PER_SECOND * gap
                for j, detection in enumerate(detections):
                    distance = min(_distance(predicted, detection["floor"]), _distance(track["pos"], detection["floor"]))
                    if distance <= gate:
                        costs[i, j] = distance / gate + 0.6 * appearance_distance(track["appearance"], detection["appearance"])
            rows, columns = linear_sum_assignment(costs)
            ambiguous = set()
            for i, j in zip(rows, columns):
                if costs[i, j] >= big:
                    continue
                # Too close to call: another person fits almost as well. End the
                # tracklet here rather than risk handing it to the wrong person.
                row_alternatives = np.delete(costs[i], j)
                column_alternatives = np.delete(costs[:, j], i)
                runner_up = min(row_alternatives.min(initial=big), column_alternatives.min(initial=big))
                if runner_up < big and runner_up - costs[i, j] < AMBIGUITY_MARGIN:
                    ambiguous.add(i)
                    continue
                track, detection = active[i], detections[j]
                gap = (sample_index - track["last"]) / TRACK_FPS
                velocity = ((detection["floor"][0] - track["pos"][0]) / gap, (detection["floor"][1] - track["pos"][1]) / gap)
                track["vel"] = (0.5 * track["vel"][0] + 0.5 * velocity[0], 0.5 * track["vel"][1] + 0.5 * velocity[1])
                track["pos"], track["last"] = detection["floor"], sample_index
                track["observations"].append((sample_index, detection))
                if detection["score"] >= 0.45:
                    track["appearance"] = 0.85 * track["appearance"] + 0.15 * detection["appearance"]
                matched_detections.add(j)
            # A tracklet whose detection was taken as ambiguous ends now.
            still = []
            for i, track in enumerate(active):
                if i not in ambiguous and (track["last"] == sample_index or sample_index - track["last"] <= TRACKLET_MAX_SKIP):
                    still.append(track)
                else:
                    finished.append(track)
            active = still
        for j, detection in enumerate(detections):
            if j in matched_detections:
                continue
            active.append({"id": next_id, "pos": detection["floor"], "vel": (0.0, 0.0), "last": sample_index,
                           "appearance": np.asarray(detection["appearance"], dtype=float),
                           "observations": [(sample_index, detection)]})
            next_id += 1
    finished.extend(active)
    tracklets = []
    for track in finished:
        observations = track["observations"]
        weights = np.asarray([d["score"] for _, d in observations])
        appearance = (np.asarray([d["appearance"] for _, d in observations]) * weights[:, None]).sum(0) / weights.sum()
        tracklets.append({"id": track["id"], "start": observations[0][0], "end": observations[-1][0],
                          "observations": observations, "appearance": appearance,
                          "frames": len(observations),
                          "end_velocity": _velocity(observations[-4:]), "start_velocity": _velocity(observations[:4])})
    tracklets.sort(key=lambda t: t["start"])
    return tracklets


# ---------------------------------------------------------------------------
# Identities: join tracklets into people
# ---------------------------------------------------------------------------

MAX_EDGE_OVERLAP = 3          # frames two pieces of one person may overlap at their ends


def _overlaps(identity, tracklet):
    """True if the person is already somewhere else while this tracklet runs.

    A few frames of overlap at the very ends are allowed when both pieces
    agree on where the person is (a duplicate box on the same dancer).
    """
    for other in identity["tracklets"]:
        first, last = max(other["start"], tracklet["start"]), min(other["end"], tracklet["end"])
        if first > last:
            continue
        at_edge = other["start"] <= tracklet["start"] <= other["end"] < tracklet["end"] or \
            tracklet["start"] < other["start"] <= tracklet["end"] <= other["end"]
        if not at_edge or last - first + 1 > MAX_EDGE_OVERLAP:
            return True
        theirs = dict(other["observations"])
        if any(index in theirs and _distance(theirs[index]["floor"], detection["floor"]) > 0.08
               for index, detection in tracklet["observations"] if first <= index <= last):
            return True
    return False


def _trim(identity, tracklet):
    """Drop the frames this person already has (edge overlap) from a new tracklet."""
    taken = {index for other in identity["tracklets"] for index, _ in other["observations"]}
    kept = [(index, detection) for index, detection in tracklet["observations"] if index not in taken]
    if not kept:
        return None
    if len(kept) != len(tracklet["observations"]):
        tracklet["observations"] = kept
        tracklet["start"], tracklet["end"], tracklet["frames"] = kept[0][0], kept[-1][0], len(kept)
    return tracklet


def _link_cost(identity, tracklet):
    """Cost of saying this tracklet is this person, or None if impossible."""
    appearance = appearance_distance(identity["appearance"], tracklet["appearance"])
    before = max((t for t in identity["tracklets"] if t["start"] < tracklet["start"]), key=lambda t: t["end"], default=None)
    after = min((t for t in identity["tracklets"] if t["start"] > tracklet["start"]), key=lambda t: t["start"], default=None)
    spatial = 0.0
    close_neighbours = 0
    for neighbour, (a, b) in ((before, ("end", "start")), (after, ("start", "end"))):
        if neighbour is None:
            continue
        gap = abs(tracklet[b] - neighbour[a]) / TRACK_FPS
        neighbour_point = neighbour["observations"][-1 if a == "end" else 0][1]["floor"]
        tracklet_point = tracklet["observations"][0 if b == "start" else -1][1]["floor"]
        # Where each side was heading: people keep moving through a crossing,
        # so the continuation in the same direction is the likely owner.
        reach = min(gap, 2.0)
        sign = 1 if a == "end" else -1
        nv = neighbour["end_velocity" if a == "end" else "start_velocity"]
        tv = tracklet["start_velocity" if b == "start" else "end_velocity"]
        forward = (neighbour_point[0] + sign * nv[0] * reach, neighbour_point[1] + sign * nv[1] * reach)
        backward = (tracklet_point[0] - sign * tv[0] * reach, tracklet_point[1] - sign * tv[1] * reach)
        distance = min(_distance(neighbour_point, tracklet_point),
                       0.5 * (_distance(forward, tracklet_point) + _distance(backward, neighbour_point)))
        allowed = 0.12 + 0.45 * gap
        if distance > allowed:
            return None
        if gap <= 4.0:
            close_neighbours += 1
            spatial += distance / allowed
    if close_neighbours:
        return 0.55 * appearance + 0.45 * spatial / close_neighbours
    # Long gap (left and came back, or hidden a long time): colours must agree.
    return appearance + 0.1


def build_identities(tracklets, target_count, sample_count):
    """Greedy global assignment: long tracklets first, one tracklet per person at a time."""
    import numpy as np

    if target_count < 1 or not tracklets:
        return []
    # Seed people from the moment when the most long tracklets are on stage together.
    best_index, best_score = None, -1
    for index in range(sample_count):
        alive = [t for t in tracklets if t["start"] <= index <= t["end"]]
        if len(alive) < target_count:
            continue
        score = sum(sorted((t["frames"] for t in alive), reverse=True)[:target_count])
        if score > best_score:
            best_index, best_score = index, score
    if best_index is None:
        alive = sorted(tracklets, key=lambda t: t["frames"], reverse=True)
        seeds = []
        for tracklet in alive:
            if all(tracklet["end"] < s["start"] or s["end"] < tracklet["start"] for s in seeds):
                seeds.append(tracklet)
            if len(seeds) == target_count:
                break
    else:
        alive = [t for t in tracklets if t["start"] <= best_index <= t["end"]]
        seeds = sorted(alive, key=lambda t: t["frames"], reverse=True)[:target_count]

    def floor_at(tracklet, index):
        return min(tracklet["observations"], key=lambda item: abs(item[0] - index))[1]["floor"]

    reference = best_index if best_index is not None else seeds[0]["start"]
    seeds.sort(key=lambda t: floor_at(t, reference)[0])  # numbered left to right
    identities = [{"tracklets": [seed], "appearance": np.asarray(seed["appearance"], dtype=float),
                   "weight": seed["frames"]} for seed in seeds]
    seeded = {id(seed) for seed in seeds}
    for tracklet in sorted(tracklets, key=lambda t: t["frames"], reverse=True):
        if id(tracklet) in seeded:
            continue
        options = []
        for identity in identities:
            if _overlaps(identity, tracklet):
                continue
            cost = _link_cost(identity, tracklet)
            if cost is not None:
                options.append((cost, identity))
        options.sort(key=lambda option: option[0])
        if options and options[0][0] <= LINK_MAX_COST:
            # A short tracklet that two people explain equally well is dropped:
            # guessing is what made dots swap owners before.
            if tracklet["frames"] < 4 and len(options) > 1 and options[1][0] - options[0][0] < 0.05:
                continue
            identity = options[0][1]
            tracklet = _trim(identity, tracklet)
            if tracklet is None:
                continue  # nothing new: the person already has all these frames
            identity["tracklets"].append(tracklet)
            total = identity["weight"] + tracklet["frames"]
            identity["appearance"] = (identity["appearance"] * identity["weight"] + tracklet["appearance"] * tracklet["frames"]) / total
            identity["weight"] = total
    for identity in identities:
        identity["tracklets"].sort(key=lambda t: t["start"])
    print(json.dumps({"tracklets": len(tracklets), "people": len(identities),
                      "used": sum(len(i["tracklets"]) for i in identities)}), file=sys.stderr, flush=True)
    return identities


# ---------------------------------------------------------------------------
# Per-person paths, exits, smoothing
# ---------------------------------------------------------------------------

def _near_exit(detection, velocity_x=0.0, direction=1):
    """At the edge of the *picture*, or walking towards it (direction=1: leaving, -1: arriving).

    "Walked off" means leaving the video frame. Standing past the marked floor
    (common when the camera zooms out) is not leaving: those people are
    hidden from the floor map, not gone.
    """
    left, top, right, bottom = detection["box"]
    if left <= 0.03 or right >= 0.97 or bottom >= 0.985:
        return True
    # Where the body centre would be one second later (leaving) / earlier (arriving).
    ahead = (left + right) / 2 + direction * velocity_x
    return ahead <= 0.04 or ahead >= 0.96


def _in_shot(sample, detection):
    """Is this (reference-frame) position inside what the camera shows in this frame?"""
    view = sample.get("view")
    if view is None or "reference" not in detection:
        return True
    cx, cy = sum(p[0] for p in view) / 4, sum(p[1] for p in view) / 4
    # Shrink the view a little: someone half cut off by the frame edge is not "in shot".
    shrunk = [{"x": cx + 0.94 * (x - cx), "y": cy + 0.94 * (y - cy)} for x, y in view]
    return point_inside_stage(detection["reference"][0], detection["reference"][1], shrunk)


def person_paths(identities, samples):
    """Position and presence for every person at every frame.

    present=False means the person walked off (grey, frozen dot). A person the
    camera simply is not showing (zoomed in / panned away) keeps their last
    position and colour: they are still dancing on stage.
    """
    sample_count = len(samples)

    def out_of_shot(detection, frames):
        frames = list(frames)
        if not frames:
            return False
        hidden = sum(not _in_shot(samples[i], detection) for i in frames)
        return hidden >= 0.5 * len(frames)

    paths = []
    for identity in identities:
        observed = {}
        for tracklet in identity["tracklets"]:
            for index, detection in tracklet["observations"]:
                observed[index] = detection
        indices = sorted(observed)

        def heading(index, direction):
            """Sideways speed in the picture around an observation (before it when leaving, after when arriving)."""
            window = sorted(i for i in indices if 0 <= (index - i) * direction <= 3)
            if len(window) < 2 or (window[-1] - window[0]) / TRACK_FPS < 0.6:
                return 0.0
            centre = [(observed[i]["box"][0] + observed[i]["box"][2]) / 2 for i in (window[0], window[-1])]
            return (centre[1] - centre[0]) / ((window[-1] - window[0]) / TRACK_FPS)

        def leaves(index):
            return _near_exit(observed[index], heading(index, 1), 1)

        def arrives(index):
            return _near_exit(observed[index], heading(index, -1), -1)
        positions = [None] * sample_count
        present = [True] * sample_count
        for index in indices:
            positions[index] = observed[index]["floor"]
        first, last = indices[0], indices[-1]
        # Before the first sighting / after the last: off stage if that
        # sighting is at an edge, otherwise just not detected yet.
        entered_late = (first / TRACK_FPS >= EXIT_MIN_SECONDS and arrives(first)
                        and not out_of_shot(observed[first], range(0, first)))
        for index in range(0, first):
            positions[index] = observed[first]["floor"]
            present[index] = not entered_late
        left_early = ((sample_count - 1 - last) / TRACK_FPS >= EXIT_MIN_SECONDS and leaves(last)
                      and not out_of_shot(observed[last], range(last + 1, sample_count)))
        for index in range(last + 1, sample_count):
            positions[index] = observed[last]["floor"]
            present[index] = not left_early
        for a, b in zip(indices, indices[1:]):
            if b - a <= 1:
                continue
            gap = (b - a) / TRACK_FPS
            camera = out_of_shot(observed[a], range(a + 1, b)) or out_of_shot(observed[b], range(a + 1, b))
            left_stage = gap >= EXIT_MIN_SECONDS and leaves(a) and arrives(b) and not camera
            pa, pb = observed[a]["floor"], observed[b]["floor"]
            for index in range(a + 1, b):
                if left_stage:
                    positions[index], present[index] = pa, False
                elif gap <= OCCLUSION_MAX_SECONDS:
                    ratio = (index - a) / (b - a)
                    positions[index] = (pa[0] + (pb[0] - pa[0]) * ratio, pa[1] + (pb[1] - pa[1]) * ratio)
                else:
                    positions[index] = pa
        paths.append({"positions": positions, "present": present, "observed": set(indices)})
    return paths


def smooth_paths(paths):
    """Rolling median while present: removes foot jitter, keeps real moves sharp."""
    import numpy as np

    half = max(1, int(round(SMOOTH_SECONDS * TRACK_FPS / 2)))
    for path in paths:
        positions, present = path["positions"], path["present"]
        smoothed = list(positions)
        for index in range(len(positions)):
            if not present[index]:
                continue
            window = [positions[k] for k in range(max(0, index - half), min(len(positions), index + half + 1))
                      if present[k]]
            xs, ys = np.median([p[0] for p in window]), np.median([p[1] for p in window])
            smoothed[index] = (float(xs), float(ys))
        path["positions"] = smoothed
    return paths


# ---------------------------------------------------------------------------
# Formations: holds where everyone stays put
# ---------------------------------------------------------------------------

def _relative(positions, present):
    """Layout relative to the group centre, with depth scaled down.

    Shape is what makes a formation: the whole group stepping forward or the
    camera slowly zooming/panning must not count as a new formation.
    """
    import numpy as np

    weights = present[..., None].astype(float)
    centre = (positions * weights).sum(-2, keepdims=True) / np.maximum(1.0, weights.sum(-2, keepdims=True))
    relative = positions - centre
    relative[..., 1] *= DEPTH_WEIGHT
    return relative


def _order_changed(a, b, present):
    """Two dancers clearly swapped left/right order."""
    for i in range(len(a)):
        for j in range(i + 1, len(a)):
            if not (present[i] and present[j]):
                continue
            before, after = a[i][0] - a[j][0], b[i][0] - b[j][0]
            if before * after < 0 and min(abs(before), abs(after)) >= 0.05:
                return True
    return False


def find_holds(paths, sample_count):
    import numpy as np

    if not paths:
        return []
    absolute = np.asarray([[p["positions"][i] for p in paths] for i in range(sample_count)], dtype=float)
    present = np.asarray([[p["present"][i] for p in paths] for i in range(sample_count)], dtype=bool)
    positions = _relative(absolute, present)
    weights = present[..., None].astype(float)
    centroids = (absolute * weights).sum(1) / np.maximum(1.0, weights.sum(1))
    minimum = max(2, int(round(HOLD_MIN_SECONDS * TRACK_FPS)))
    holds = []
    start = 0
    while start < sample_count:
        end = start + 1
        while end < sample_count and (present[end] == present[start]).all():
            window = positions[start:end + 1]
            centre = np.median(window, axis=0)
            spread = np.linalg.norm(window - centre, axis=2)[:, present[start]]
            if spread.size and spread.max() > HOLD_RADIUS:
                break
            # Whole group travelling quickly (not slow camera drift) ends the hold.
            recent = max(start, end - int(round(1.5 * TRACK_FPS)))
            if np.linalg.norm(centroids[end] - centroids[recent]) > 0.08:
                break
            end += 1
        if end - start >= minimum:
            holds.append({"start": start, "end": end, "points": np.median(absolute[start:end], axis=0),
                          "shape": np.median(positions[start:end], axis=0), "present": present[start].copy()})
            start = end
        else:
            start += 1
    return holds


def merge_holds(holds):
    """Consecutive holds with nearly the same layout are one formation."""
    import numpy as np

    merged = []
    for hold in holds:
        if merged:
            previous = merged[-1]
            same_presence = (previous["present"] == hold["present"]).all()
            moved = np.linalg.norm(previous["shape"] - hold["shape"], axis=1)[hold["present"]]
            mask = hold["present"]
            # The whole group travelling across the stage is a new formation;
            # slow camera drift between two neighbouring holds is far smaller.
            shift = np.linalg.norm(previous["points"][mask].mean(0) - hold["points"][mask].mean(0)) if mask.any() else 0.0
            if (same_presence and (not moved.size or moved.max() <= MERGE_DISTANCE) and shift <= GROUP_SHIFT
                    and not _order_changed(previous["points"], hold["points"], hold["present"])):
                previous["end"] = hold["end"]
                continue
        merged.append(dict(hold))
    return merged


def formation_timeline(holds, identities):
    formations = []
    for hold in holds:
        points = []
        for person, ((x, y), present) in enumerate(zip(hold["points"], hold["present"])):
            point = {"x": round(float(x), 4), "y": round(float(y), 4), "color": person % 10, "track_id": person}
            if not present:
                point["absent"] = True
            points.append(point)
        formations.append({"time": round(hold["start"] / TRACK_FPS, 2), "points": points})
    return formations


# ---------------------------------------------------------------------------

def build_formations(paths, samples, stage_corners, reference_time=0.0):
    """Everything after the pose model: camera, floor positions, people, formations."""
    timings = {}
    step = time.perf_counter()
    transform = stage_projection(stage_corners)
    camera, moved = measure_camera(paths, samples, int(round(reference_time * TRACK_FPS)))
    timings["camera"] = time.perf_counter() - step
    step = time.perf_counter()
    samples = place_people(paths, samples, camera, stage_corners, transform)
    timings["place"] = time.perf_counter() - step
    set_stage(root_of(paths), "building-formations")
    step = time.perf_counter()
    target = choose_target_count(samples)
    tracklets = build_tracklets(samples)
    identities = build_identities(tracklets, target, len(samples))
    people = smooth_paths(person_paths(identities, samples)) if identities else []
    holds = merge_holds(find_holds(people, len(samples)))
    formations = formation_timeline(holds, identities)
    timings["formations"] = time.perf_counter() - step
    print(json.dumps({"timings": {k: round(v, 1) for k, v in timings.items()}, "camera_moved_frames": moved,
                      "formations": len(formations)}), file=sys.stderr, flush=True)
    return {"engine": "formation-v19", "people": len(identities), "formations": formations}, people


def analyze_frames(paths, root, stage_corners, reference_time=0.0):
    started = time.perf_counter()
    samples = detect_people(paths, root)
    detected = time.perf_counter()
    result, _ = build_formations(paths, samples, stage_corners, reference_time)
    print(f"[formation] pose {detected - started:.1f}s, rest {time.perf_counter() - detected:.1f}s", file=sys.stderr, flush=True)
    return result


def analyze(video_id, root, stage_corners, reference_time=0.0):
    stage_projection(stage_corners)  # validate before downloading
    if os.name == "posix":
        try:
            os.nice(10)
        except OSError:
            pass
    began = time.perf_counter()
    video = download_clip(video_id, root)
    downloaded = time.perf_counter()
    paths = extract_frames(video, root)
    print(f"[formation] download {downloaded - began:.1f}s, frames {time.perf_counter() - downloaded:.1f}s",
          file=sys.stderr, flush=True)
    return analyze_frames(paths, root, stage_corners, reference_time)


if __name__ == "__main__":
    import re
    import traceback
    if len(sys.argv) not in (4, 5) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", sys.argv[1]):
        raise SystemExit("Invalid video ID")
    root = Path(sys.argv[2])
    try:
        corners = json.loads(sys.argv[3])
        if (not isinstance(corners, list) or len(corners) != 4 or
            not all(isinstance(point, dict) and isinstance(point.get("x"), (int, float)) and
                    isinstance(point.get("y"), (int, float)) and
                    0 <= point["x"] <= 1 and 0 <= point["y"] <= 1 for point in corners)):
            raise ValueError("invalid-stage-corners")
        # Optional 4th argument: the video time (seconds) of the frame the corners were marked on.
        reference_time = float(sys.argv[4]) if len(sys.argv) == 5 else 0.0
        if not 0 <= reference_time <= MAX_DURATION:
            reference_time = 0.0
        print(json.dumps(analyze(sys.argv[1], root, corners, reference_time), separators=(",", ":")))
    except subprocess.TimeoutExpired:
        print(json.dumps({"error": "download-timeout" if (root / "stage").read_text().strip() == "downloading" else "decode-failed"}))
        raise SystemExit(1)
    except subprocess.CalledProcessError:
        stage = (root / "stage").read_text().strip()
        print(json.dumps({"error": "download-failed" if stage == "downloading" else "decode-failed"}))
        raise SystemExit(1)
    except Exception as error:
        stage = (root / "stage").read_text().strip() if (root / "stage").exists() else "unknown"
        reason = "dependency-missing" if isinstance(error, (ImportError, ModuleNotFoundError)) else "analysis-failed"
        if str(error) in ("download-rejected", "tool-missing", "invalid-stage-corners"):
            reason = str(error)
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"error": reason, "stage": stage}))
        raise SystemExit(1)
