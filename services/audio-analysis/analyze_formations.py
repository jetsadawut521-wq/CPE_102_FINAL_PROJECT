"""Build a stable, timestamped formation timeline from a YouTube practice clip."""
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
# Observe crossings more often without running pose inference on every frame.
SAMPLE_FPS = 2.0
MOTION_STEPS = 4
# Use a smaller input for CPU pose inference. Clothing descriptors still use
# the full extracted image and the timeline keeps the same sample rate.
POSE_IMAGE_SIZE = 640


def set_stage(root, stage):
    (root / "stage").write_text(stage)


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


def project_samples(samples, transform, root):
    set_stage(root, "projecting-floor")
    last_positions = {}
    for sample in samples:
        for point in sample["points"]:
            projected = project_point(point, transform)
            # Pose landmarks can be confident yet geometrically wrong. Don't
            # clamp an ankle projected outside the calibrated floor to an edge;
            # that creates dots at the very top/bottom of the map. Try the
            # person box's lower-leg anchor first, then retain an in-stage point.
            if projected and 0.03 <= projected["x"] <= 0.97 and 0.03 <= projected["y"] <= 0.97:
                point["x"], point["y"] = projected["x"], projected["y"]
            else:
                fallback = project_point(point.get("fallback", point), transform)
                track_id = point.get("track_id")
                if fallback:
                    point["x"], point["y"] = fallback["x"], fallback["y"]
                elif track_id in last_positions:
                    point["x"], point["y"] = last_positions[track_id]
                else:
                    point["x"], point["y"] = 0.5, 0.5
            if point.get("track_id") is not None:
                last_positions[point["track_id"]] = (point["x"], point["y"])
    return samples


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


def detector_frames(video_id, root):
    set_stage(root, "downloading")
    output = root / "clip.%(ext)s"
    command = [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-progress", "--no-warnings",
               "--ignore-config", *( ["--js-runtimes", "node"] if shutil.which("node") else [] ),
               "--socket-timeout", "15", "--retries", "1", "--extractor-retries", "1", "--fragment-retries", "1",
               "--max-filesize", "250M", "--match-filter", f"duration > 0 & duration <= {MAX_DURATION} & !is_live",
               "-f", "bestvideo[height<=480]+bestaudio/best[height<=480]/best",
               "-o", str(output), f"https://www.youtube.com/watch?v={video_id}"]
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL, timeout=180)
    videos = [path for path in root.glob("clip.*") if path.suffix not in (".part", ".ytdl", ".download")]
    if not videos:
        raise RuntimeError("download-rejected")
    video = videos[0]
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("tool-missing")
    set_stage(root, "extracting-frames")
    frames = root / "frames"
    frames.mkdir()
    subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-i", str(video), "-vf",
                    f"fps={SAMPLE_FPS * MOTION_STEPS},scale=960:540:force_original_aspect_ratio=decrease", "-q:v", "4",
                    "-threads", "1", str(frames / "%06d.jpg")], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    paths = sorted(frames.glob("*.jpg"))
    if not paths:
        raise RuntimeError("decode-failed")
    return paths[::MOTION_STEPS]


def formation_distance(left, right):
    if len(left) != len(right):
        return 1.0
    distances = [((a["x"] - b["x"]) ** 2 + (a["y"] - b["y"]) ** 2) ** 0.5 for a, b in zip(left, right)]
    return 0.5 * (sum(distances) / len(distances)) + 0.5 * max(distances, default=0.0)


def average_points(samples):
    size = len(samples[0])
    return [{"x": sum(sample[i]["x"] for sample in samples) / len(samples),
             "y": sum(sample[i]["y"] for sample in samples) / len(samples),
             "color": samples[0][i].get("color", i % 10),
             "track_id": samples[0][i].get("track_id", i)} for i in range(size)]


def clothing_histogram(rgb, box, hips, shoulders=()):
    import numpy as np

    height, width = rgb.shape[:2]
    left, top, right, bottom = box
    box_height = bottom - top
    box_width = right - left
    center = (left + right) / 2
    hip_x, hip_y = np.mean(hips, axis=0) if len(hips) else (center * width, (top + 0.52 * box_height) * height)
    hip_x = float(np.clip(hip_x / width, left + 0.22 * box_width, right - 0.22 * box_width))
    hip_y = float(np.clip(hip_y / height, top + 0.35 * box_height, top + 0.68 * box_height))

    def histogram(x, y0, y1, half_width):
        crop = rgb[int(y0 * height):int(y1 * height), int((x - half_width) * width):int((x + half_width) * width)]
        if not crop.size:
            return np.full(64, 1 / 64, dtype=float)
        counts = np.histogramdd(crop.reshape(-1, 3), bins=(4, 4, 4), range=((0, 256),) * 3)[0].ravel()
        return counts / counts.sum()

    torso_x, torso_start, torso_end = center, top + 0.20 * box_height, top + 0.43 * box_height
    if len(shoulders) and len(hips):
        shoulder_x, shoulder_y = np.mean(shoulders, axis=0)
        shoulder_y = float(np.clip(shoulder_y / height, top, bottom))
        if hip_y - shoulder_y >= 0.09 * box_height:
            torso_x = float(np.clip((shoulder_x / width + hip_x) / 2, left + 0.2 * box_width, right - 0.2 * box_width))
            torso_start = shoulder_y + 0.15 * (hip_y - shoulder_y)
            torso_end = shoulder_y + 0.72 * (hip_y - shoulder_y)
    torso = histogram(torso_x, torso_start, torso_end, 0.20 * box_width)
    hips_and_shorts = histogram(hip_x, hip_y - 0.04 * box_height, hip_y + 0.12 * box_height, 0.20 * box_width)
    # Keep the shirt useful when kneeling makes the lower-body crop unreliable.
    return np.concatenate((0.5 * torso, 0.5 * hips_and_shorts)).tolist()


def torso_pattern(gray, pose, confidence):
    """Sample a shoulder-to-hip patch in body coordinates, independent of stage position."""
    import cv2
    import numpy as np

    joints = [5, 6, 12, 11]
    if len(pose) <= 12 or min(confidence[joints]) < .55:
        return None
    corners = np.asarray(pose[joints], dtype=np.float32)
    if not cv2.isContourConvex(corners) or cv2.contourArea(corners) < 150:
        return None
    # Stay inside the silhouette to avoid learning the adjacent dancer or backdrop.
    corners = corners.mean(axis=0) + .78 * (corners - corners.mean(axis=0))
    if (corners < 0).any() or (corners >= [gray.shape[1], gray.shape[0]]).any():
        return None
    target = np.float32([[0, 0], [15, 0], [15, 23], [0, 23]])
    patch = cv2.warpPerspective(gray, cv2.getPerspectiveTransform(corners, target), (16, 24))
    pattern = cv2.resize(patch, (6, 8), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()
    if pattern.std() < 10:
        return None
    pattern -= pattern.mean()
    return pattern / np.linalg.norm(pattern)


def pattern_matches(tracks, detections):
    """Reward only distinctive, reciprocal texture matches across the visible group."""
    import numpy as np

    scores = np.zeros((len(tracks), len(detections)))
    for i, track in enumerate(tracks):
        for j, detection in enumerate(detections):
            pattern = detection.get("pattern")
            if pattern is not None and track["patterns"]:
                scores[i, j] = max(float(template @ pattern) for template in track["patterns"])
    matches = {}
    for i, row in enumerate(scores):
        j = int(row.argmax())
        competitor = max(0., np.max(np.delete(row, j), initial=0.),
                         np.max(np.delete(scores[:, j], i), initial=0.))
        margin = row[j] - competitor
        if row[j] >= .75 and margin >= .15:
            matches[i, j] = min(.34, margin * .55)
    return matches


def measure_motion(previous, frames):
    """Follow torso features through intermediate frames, rejecting inconsistent flow."""
    import cv2
    import numpy as np

    height, width = frames[0].shape
    groups, seeds = [], []
    for person in previous:
        hull = person.get("torso")
        if hull is None:
            continue
        mask = np.zeros((height, width), np.uint8)
        cv2.fillConvexPoly(mask, hull, 255)
        for other in previous:
            if other is not person and other.get("torso") is not None:
                cv2.fillConvexPoly(mask, other["torso"], 0)
        corners = cv2.goodFeaturesToTrack(frames[0], 18, .015, 3, mask=mask)
        if corners is not None and len(corners) >= 4:
            groups.append((person, slice(len(seeds), len(seeds) + len(corners))))
            seeds.extend(corners)
    if not seeds:
        return
    start = np.array(seeds)
    points = start
    valid = np.ones(len(start), dtype=bool)
    for before, after in zip(frames, frames[1:]):
        moved, ok, _ = cv2.calcOpticalFlowPyrLK(before, after, points, None, maxLevel=2)
        back, reverse_ok, _ = cv2.calcOpticalFlowPyrLK(after, before, moved, None, maxLevel=2)
        valid &= (ok.ravel() > 0) & (reverse_ok.ravel() > 0) & (np.linalg.norm(back - points, axis=2).ravel() < 1.5)
        points = moved
    for person, indices in groups:
        offsets = (points[indices] - start[indices])[valid[indices]].reshape(-1, 2)
        if len(offsets) < max(4, len(start[indices]) * .5):
            continue
        delta = np.median(offsets, axis=0)
        if np.median(np.linalg.norm(offsets - delta, axis=1)) <= 4:
            person["motion_x"] = float(delta[0] / width)


def collect_detections(paths, root, stage_corners):
    set_stage(root, "tracking-dancers")
    import numpy as np
    import torch
    import cv2
    from ultralytics import YOLO

    model_path = cached_model("yolo26s-pose.pt", YOLO_POSE_MODEL_URL)
    requested_threads = int(os.environ.get("FORMATION_THREADS", os.cpu_count() or 1))
    cv2.setNumThreads(max(1, min(2, requested_threads)))
    torch.set_num_threads(max(1, min(6, requested_threads)))
    torch.set_num_interop_threads(1)
    model = YOLO(str(model_path))
    samples = []
    previous_gray = None
    batch_size = 4
    pose_seconds = 0.0
    first_batch_seconds = 0.0
    motion_seconds = 0.0
    detection_started = time.perf_counter()
    for batch_start in range(0, len(paths), batch_size):
        batch_paths = paths[batch_start:batch_start + batch_size]
        # Crowded choreography often produces overlapping person boxes. A
        # higher NMS IoU threshold keeps adjacent dancers instead of suppressing
        # one as a duplicate; a modestly lower confidence threshold helps with
        # partially occluded dancers. Stage-polygon filtering below still
        # rejects detections outside the calibrated performance area.
        pose_started = time.perf_counter()
        results = model.predict([str(path) for path in batch_paths], imgsz=POSE_IMAGE_SIZE, batch=batch_size,
                                conf=0.14, iou=0.78, max_det=32, device="cpu", verbose=False)
        elapsed = time.perf_counter() - pose_started
        pose_seconds += elapsed
        if batch_start == 0:
            first_batch_seconds = elapsed
        for offset, result in enumerate(results):
            index = batch_start + offset
            # Ultralytics stores the decoded source frame in BGR order.
            rgb = np.asarray(result.orig_img)[:, :, ::-1]
            gray = cv2.cvtColor(result.orig_img, cv2.COLOR_BGR2GRAY)
            height, width = rgb.shape[:2]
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
                    # Dancers farther from the camera can be much smaller in
                    # frame, especially when arranged in depth. Keep these
                    # detections for the stage-bound and temporal filters below.
                    if box_height < 0.04 or box_width < 0.012:
                        continue
                    confidence = keypoint_scores[detection_index] if keypoint_scores is not None else np.ones(len(pose))
                    # COCO keypoint order: hips 11/12, knees 13/14, ankles 15/16.
                    ankles = [pose[k] for k in (15, 16) if len(pose) > k and confidence[k] >= 0.3]
                    hips = [pose[k] for k in (11, 12) if len(pose) > k and confidence[k] >= 0.25]
                    shoulders = [pose[k] for k in (5, 6) if len(pose) > k and confidence[k] >= 0.3]
                    legs = [pose[k] for k in (11, 12, 13, 14, 15, 16)
                            if len(pose) > k and confidence[k] >= 0.2]
                    # Pose models sometimes assign an occluded dancer the
                    # visible dancer's ankles, or put ankles around the torso.
                    # Accept ankle coordinates only when they lie in the lower
                    # part of this detection box; otherwise use the box floor
                    # edge. This prevents a hidden rear dancer's dot jumping
                    # toward the back wall because a knee/hip was used as a
                    # pretend foot.
                    box_top_px, box_bottom_px = top * height, bottom * height
                    ankle_y_px = float(np.mean([point[1] for point in ankles])) if ankles else None
                    ankle_is_plausible = (ankle_y_px is not None and
                                          box_top_px + box_height * height * 0.78 <= ankle_y_px <=
                                          box_bottom_px + box_height * height * 0.12)
                    usable_ankles = ankles if ankle_is_plausible else []
                    anchor_x = float(np.mean([point[0] for point in usable_ankles])) if len(usable_ankles) == 2 else (
                        float(np.mean([point[0] for point in hips])) if hips else (left_px + right_px) / 2)
                    # Average both plausible ankles to avoid a lunge/extended
                    # foot pulling the depth coordinate to one side.
                    anchor_y = (ankle_y_px / height if ankle_is_plausible else bottom)
                    anchor_x_normalized = anchor_x / width
                    if not point_inside_stage(anchor_x_normalized, anchor_y, stage_corners):
                        continue
                    fallback_x = float(np.mean([point[0] for point in hips])) / width if hips else (left + right) / 2
                    fallback_y = bottom
                    torso_joints = [5, 6, 12, 11]
                    torso = None
                    if len(pose) > 12 and min(confidence[torso_joints]) >= .5:
                        torso = cv2.convexHull(np.int32(pose[torso_joints] * .5))
                    candidates.append({"x": anchor_x_normalized, "y": anchor_y, "torso": torso,
                                       "fallback": {"x": fallback_x, "y": fallback_y},
                                       "score": float(score), "box": (left, top, right, bottom),
                                       "shape": box_width / max(0.01, box_height),
                                       "pattern": torso_pattern(gray, pose, confidence),
                                       "appearance": clothing_histogram(rgb, (left, top, right, bottom), hips, shoulders)})
            unique_candidates = []
            for candidate in sorted(candidates, key=lambda item: item["score"], reverse=True):
                if any(is_duplicate_detection(candidate, kept) for kept in unique_candidates):
                    continue
                unique_candidates.append(candidate)
            small_gray = cv2.resize(gray, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA)
            motion_started = time.perf_counter()
            if index and paths[index].stem.isdecimal() and paths[index - 1].stem.isdecimal():
                first, last = int(paths[index - 1].stem), int(paths[index].stem)
                if last - first == MOTION_STEPS:
                    middle = [cv2.imread(str(paths[index].with_name(f"{i:0{len(paths[index].stem)}d}.jpg")),
                                         cv2.IMREAD_REDUCED_GRAYSCALE_2) for i in range(first + 1, last)]
                    if all(frame is not None for frame in middle) and previous_gray.shape == small_gray.shape:
                        size = (small_gray.shape[1], small_gray.shape[0])
                        middle = [frame if frame.shape == small_gray.shape else cv2.resize(frame, size)
                                  for frame in middle]
                        measure_motion(samples[-1]["points"], [previous_gray, *middle, small_gray])
            motion_seconds += time.perf_counter() - motion_started
            previous_gray = small_gray
            samples.append({"index": index, "time": index / SAMPLE_FPS, "points": unique_candidates})
    print(f"[formation-pose] {len(paths)} samples in {time.perf_counter() - detection_started:.1f}s "
          f"(pose {pose_seconds:.1f}s, first batch {first_batch_seconds:.1f}s, motion {motion_seconds:.1f}s)",
          file=sys.stderr, flush=True)
    return samples


def choose_target_count(samples):
    counts = Counter(len(sample["points"]) for sample in samples if len(sample["points"]) >= 2)
    if not counts:
        return 0
    supported = set()
    frame_counts = [len(sample["points"]) for sample in samples]
    for start in range(max(1, len(frame_counts) - 4)):
        window = Counter(count for count in frame_counts[start:start + 5] if count >= 2)
        supported.update(count for count, frequency in window.items() if frequency >= 3)
    # Prefer the largest count that is repeatedly visible in a local window.
    # A clip often spends more time in tight/occluded formations, so choosing
    # the global mode systematically drops dancers who are visible in the more
    # open formations. A count must recur locally and in a meaningful share
    # of the clip so a short burst of duplicate pose boxes cannot add a dancer.
    minimum_support = max(3, (len(samples) * 7 + 99) // 100)
    persistent = [count for count in supported if counts[count] >= minimum_support]
    if persistent:
        target = max(persistent)
        selection = "largest-persistent-count"
    else:
        target = max(counts, key=lambda count: (counts[count], count))
        selection = "most-frequent-fallback"
    print(json.dumps({"formation_counts": dict(sorted(counts.items())),
                      "persistent_counts": sorted(supported), "selected_count": target,
                      "selection": selection}),
          file=sys.stderr, flush=True)
    return target


def track_people(samples, target_count):
    from scipy.optimize import linear_sum_assignment
    import numpy as np

    tracks = []
    tracked_samples = []
    for sample in samples:
        detections = sample["points"]
        assignments = []
        if not tracks:
            if len(detections) < target_count:
                tracked_samples.append({**sample, "points": [], "assignments": []})
                continue
            initial = sorted(sorted(detections, key=lambda item: item["score"], reverse=True)[:target_count],
                             key=lambda item: item["x"])
            for track_id, detection in enumerate(initial):
                tracks.append({"id": track_id, "x": detection["x"], "y": detection["y"], "box": detection["box"],
                               "shape": detection["shape"], "previous": detection, "index": sample["index"],
                               "patterns": [detection["pattern"]] if detection.get("pattern") is not None else [],
                               "fallback": detection["fallback"],
                               "vx": 0.0, "vy": 0.0, "time": sample["time"],
                               "appearance": detection["appearance"], "missing": 0})
                assignments.append({"id": track_id, "point": {"x": detection["x"], "y": detection["y"]},
                                    "box": detection["box"], "observed": True})
        else:
            pairs = []
            if detections:
                # Give each track an unmatched option. During an overlap,
                # assigning every visible detection can swap two dancer IDs.
                costs = np.full((len(tracks), len(detections) + len(tracks)), 1e3, dtype=float)
                visual_matches = pattern_matches(tracks, detections)
                for track_index, track in enumerate(tracks):
                    dt = max(0.1, sample["time"] - track["time"])
                    horizon = min(dt, 1.0)
                    floor_y = min(1.0, max(0.0, track["fallback"]["y"] + track["vy"] * horizon))
                    hip_x = min(1.0, max(0.0, track["fallback"]["x"] + track["vx"] * horizon))
                    if sample["index"] == track["index"] + 1 and "motion_x" in track["previous"]:
                        measured_x = track["fallback"]["x"] + track["previous"]["motion_x"]
                        hip_x = .15 * hip_x + .85 * measured_x
                    max_jump = min(0.48, 0.18 + 0.14 * dt)
                    # Expand the search after several misses so a lost track
                    # can rejoin instead of suppressing later formations.
                    missing_cost = 0.65 + 0.04 * min(track["missing"], 5)
                    costs[track_index, len(detections) + track_index] = missing_cost
                    for detection_index, detection in enumerate(detections):
                        dx = hip_x - detection["fallback"]["x"]
                        # Match depth on the bottom of the detection box. An
                        # ankle can move up the frame when a dancer kneels.
                        spatial = (dx ** 2 + (0.65 * (floor_y - detection["fallback"]["y"])) ** 2) ** 0.5
                        appearance = 0.5 * sum(abs(a - b) for a, b in zip(track["appearance"], detection["appearance"]))
                        if spatial <= max_jump:
                            shape_delta = abs(track["shape"] - detection["shape"])
                            costs[track_index, detection_index] = (spatial * 1.15 + appearance * 0.70
                                + min(0.25, shape_delta) * 0.08 - visual_matches.get((track_index, detection_index), 0.))
                rows, columns = linear_sum_assignment(costs)
                pairs = [(row, column) for row, column in zip(rows, columns) if column < len(detections)]
            matched_tracks = set()
            for track_index, detection_index in pairs:
                track = tracks[track_index]
                detection = detections[detection_index]
                dt = max(0.1, sample["time"] - track["time"])
                vx = (detection["fallback"]["x"] - track["fallback"]["x"]) / dt
                vy = (detection["fallback"]["y"] - track["fallback"]["y"]) / dt
                track["vx"] = max(-0.4, min(0.4, 0.35 * track["vx"] + 0.65 * vx))
                track["vy"] = max(-0.4, min(0.4, 0.5 * track["vy"] + 0.5 * vy))
                track["x"], track["y"], track["time"] = detection["x"], detection["y"], sample["time"]
                track["box"] = detection["box"]
                track["previous"], track["index"] = detection, sample["index"]
                track["shape"] = detection["shape"]
                track["fallback"] = detection["fallback"]
                appearance_delta = 0.5 * sum(abs(a - b) for a, b in zip(track["appearance"], detection["appearance"]))
                # Keep the original view and one recent reliable view. Bootstrap a
                # missing template only on an isolated, short, continuous step.
                pattern = detection.get("pattern")
                isolated = all(i == detection_index or abs(other["fallback"]["x"] - detection["fallback"]["x"])
                               > detection["box"][2] - detection["box"][0] for i, other in enumerate(detections))
                if pattern is not None and detection["score"] >= .55 and isolated:
                    if not track["patterns"] and not track["missing"] and max(abs(vx), abs(vy)) < .12:
                        track["patterns"] = [pattern]
                    elif (track_index, detection_index) in visual_matches:
                        track["patterns"] = [track["patterns"][0], pattern]
                # Keep a stable identity template; only adapt it when the match
                # is visually plausible so an ID switch cannot poison it.
                if appearance_delta < 0.30 and detection["score"] >= 0.3:
                    track["appearance"] = [0.96 * old + 0.04 * new
                                            for old, new in zip(track["appearance"], detection["appearance"])]
                track["missing"] = 0
                matched_tracks.add(track_index)
                assignments.append({"id": track["id"], "point": {"x": detection["x"], "y": detection["y"]},
                                    "box": detection["box"], "observed": True})
            for track_index, track in enumerate(tracks):
                if track_index in matched_tracks:
                    continue
                track["missing"] += 1
                # Keep the last measured position and timestamp for matching
                # after the overlap. Only the displayed point is extrapolated.
                horizon = min(1.0, sample["time"] - track["time"])
                x = min(1.0, max(0.0, track["x"] + track["vx"] * horizon))
                y = min(1.0, max(0.0, track["y"] + track["vy"] * horizon))
                assignments.append({"id": track["id"], "point": {"x": x, "y": y},
                                    "box": track["box"], "observed": False})

        by_id = {item["id"]: item for item in assignments}
        points = [{**by_id[track["id"]]["point"], "fallback": track["fallback"], "color": track["id"] % 10,
                   "track_id": track["id"], "observed": by_id[track["id"]]["observed"]} for track in tracks]
        tracked_samples.append({"index": sample["index"], "time": sample["time"],
                                "points": points, "assignments": assignments})
    first_full = next((i for i, sample in enumerate(tracked_samples) if sample["points"]), 0)
    if first_full > 0 and target_count >= 3:
        # Use the first complete group to give opening detections the same IDs
        # as the rest of the video, then keep only dancers actually seen.
        opening = track_people([{**sample, "time": -sample["time"]} for sample in reversed(samples[:first_full + 1])],
                               target_count)
        for i, sample in enumerate(reversed(opening[1:])):
            tracked_samples[i]["points"] = [point for point in sample["points"] if point["observed"]]
    return tracked_samples


def stabilize_tracks(samples):
    """Bridge brief occlusions, then remove small position jitter per dancer."""
    by_track = {}
    for sample_index, sample in enumerate(samples):
        for point in sample["points"]:
            by_track.setdefault(point["track_id"], []).append((sample_index, point))

    for sequence in by_track.values():
        observed = [index for index, (_, point) in enumerate(sequence) if point.get("observed", True)]
        for left_index, right_index in zip(observed, observed[1:]):
            left_sample, left = sequence[left_index]
            right_sample, right = sequence[right_index]
            gap = samples[right_sample]["time"] - samples[left_sample]["time"]
            if gap <= 0 or gap > 3.0:
                continue
            for sequence_index in range(left_index + 1, right_index):
                sample_index, point = sequence[sequence_index]
                if point.get("observed", True):
                    continue
                ratio = (samples[sample_index]["time"] - samples[left_sample]["time"]) / gap
                point["x"] = left["x"] + (right["x"] - left["x"]) * ratio
                point["y"] = left["y"] + (right["y"] - left["y"]) * ratio

        # A short median filter damps detector jitter only while the dancer is
        # staying in roughly the same spot; real formation changes stay sharp.
        for sequence_index in range(1, len(sequence) - 1):
            _, previous = sequence[sequence_index - 1]
            _, current = sequence[sequence_index]
            _, following = sequence[sequence_index + 1]
            if not all(point.get("observed", True) for point in (previous, current, following)):
                continue
            positions = [(point["x"], point["y"]) for point in (previous, current, following)]
            if max(((x - current["x"]) ** 2 + (y - current["y"]) ** 2) ** 0.5
                   for x, y in (positions[0], positions[2])) > 0.08:
                continue
            current["x"] = sorted(position[0] for position in positions)[1]
            current["y"] = sorted(position[1] for position in positions)[1]

        previous = last = None
        for sample_index, point in sequence:
            if point.get("observed", True):
                previous, last = last, (sample_index, point)
                continue
            if last is None:
                continue
            last_index, anchor = last
            gap = samples[sample_index]["time"] - samples[last_index]["time"]
            if gap > 1.5:
                continue
            # Retain the last measured depth when the track ends behind a
            # nearer dancer in the same camera column.
            velocity_x = 0.0
            if previous is not None:
                earlier_index, earlier = previous
                elapsed = samples[last_index]["time"] - samples[earlier_index]["time"]
                if 0 < elapsed <= 1.0:
                    velocity_x = (anchor["x"] - earlier["x"]) / elapsed
            projected_x = anchor["x"] + velocity_x * min(gap, 0.5)
            occluders = [
                front for front in samples[sample_index]["points"]
                if front.get("observed", True) and 0.035 <= front["y"] - anchor["y"] <= 0.26
                and (abs(front["x"] - anchor["x"]) <= 0.045
                     or (abs(front["x"] - anchor["x"]) <= 0.13 and abs(front["x"] - projected_x) <= 0.045))
            ]
            if occluders:
                front = min(occluders, key=lambda candidate: abs(candidate["x"] - projected_x))
                point.update(x=front["x"], y=anchor["y"], aligned_while_hidden=True)
    return samples


def changed_dancer_order(reference, points):
    for index, (old_a, new_a) in enumerate(zip(reference, points)):
        if not new_a.get("observed", True):
            continue
        for old_b, new_b in zip(reference[index + 1:], points[index + 1:]):
            if not new_b.get("observed", True):
                continue
            old_gap = old_a["x"] - old_b["x"]
            new_gap = new_a["x"] - new_b["x"]
            if old_gap * new_gap < 0 and min(abs(old_gap), abs(new_gap)) >= 0.05:
                return True
    return False


def changed_horizontal_alignment(reference, points):
    for index, (old_a, new_a) in enumerate(zip(reference, points)):
        if not new_a.get("observed", True):
            continue
        for old_b, new_b in zip(reference[index + 1:], points[index + 1:]):
            if not new_b.get("observed", True):
                continue
            old_gap = abs(old_a["x"] - old_b["x"])
            new_gap = abs(new_a["x"] - new_b["x"])
            if min(old_gap, new_gap) <= 0.055 and max(old_gap, new_gap) >= 0.12:
                return True
    return False


def changed_group_spacing(reference, points):
    # Several modest horizontal moves can materially reshape a wide group
    # even when no individual move reaches the usual distance threshold.
    shifts = [new["x"] - old["x"] for old, new in zip(reference, points) if new.get("observed", True)]
    if not shifts or max(shifts) - min(shifts) < 0.07:
        return False
    moved = sum(abs(shift) >= 0.045 for shift in shifts)
    return moved >= max(3, (len(reference) + 1) // 2)


def remove_brief_reversals(layouts):
    """Drop a quick excursion when orientation and spacing return to the same marks."""
    result = []
    for layout in layouts:
        if len(result) >= 2:
            before, middle = result[-2:]
            original, excursion, returned = before["points"], middle["points"], layout["points"]
            if (layout["time"] - middle["time"] <= 1.5
                    and len(original) == len(excursion) == len(returned)
                    and formation_distance(original, returned) <= 0.055):
                # Keep a brief but distinct shape, such as a pair lining up
                # front-to-back, even if it immediately opens back out.
                left = sorted(original, key=lambda point: (point["x"], point["y"]))
                right = sorted(excursion, key=lambda point: (point["x"], point["y"]))
                if (formation_distance(left, right) <= 0.085
                        and not changed_horizontal_alignment(original, excursion)):
                    result.pop()
                    continue
        result.append(layout)
    return result


def settled_layout(window):
    settled = []
    elapsed = window[-1]["time"] - window[0]["time"]
    for track in zip(*(sample["points"] for sample in window)):
        observed = [point for point in track if point.get("observed", True)]
        if not observed:
            return None
        if len(window) == 2:
            a, b = track
            max_step = 0.025 if elapsed < 0.75 else 0.045
            if (a["x"] - b["x"]) ** 2 + (a["y"] - b["y"]) ** 2 > max_step ** 2:
                return None
            x = sum(point["x"] for point in observed) / len(observed)
            y = sum(point["y"] for point in observed) / len(observed)
        else:
            # Allow a wider step when the dancer returns to the same area.
            # Require observations at both ends so an occlusion cannot look like a return.
            if not all(point.get("observed", True) for point in (track[0], track[-1])):
                return None
            first, last = track[0], track[-1]
            if (first["x"] - last["x"]) ** 2 + (first["y"] - last["y"]) ** 2 > 0.04 ** 2:
                return None
            xs = [point["x"] for point in observed]
            ys = [point["y"] for point in observed]
            if (max(xs) - min(xs)) ** 2 + (max(ys) - min(ys)) ** 2 > 0.11 ** 2:
                return None
            x = (min(xs) + max(xs)) / 2
            y = (min(ys) + max(ys)) / 2
        settled.append({**observed[0], "x": x, "y": y})
    if changed_dancer_order(window[0]["points"], window[-1]["points"]):
        return None
    return settled


def settled_horizontal_layout(window):
    """Confirm a horizontal rearrangement despite brief overlap and foot-depth jitter."""
    layout = []
    for track in zip(*(sample["points"] for sample in window)):
        supported = [point for point in track if point.get("observed", True) or point.get("aligned_while_hidden")]
        if len(supported) < 2:
            return None
        xs = [point["x"] for point in supported]
        ys = [point["y"] for point in supported]
        if max(xs) - min(xs) > 0.055 or max(ys) - min(ys) > 0.12:
            return None
        if abs(xs[-1] - xs[0]) > 0.045 or abs(ys[-1] - ys[0]) > 0.065:
            return None
        layout.append({**supported[0], "observed": True, "x": (min(xs) + max(xs)) / 2, "y": sorted(ys)[len(ys) // 2]})
    return layout


def moving_group_layout(window, reference, reference_time):
    """Update a stale layout when several dancers sustain a real displacement."""
    layout = []
    displaced = 0
    moderately_displaced = 0
    visible = 0
    for old, track in zip(reference, zip(*(sample["points"] for sample in window))):
        observed = [point for point in track if point.get("observed", True)]
        middle = track[1]
        if len(observed) >= 2:
            visible += 1
        if len(observed) == len(window):
            dx, dy = middle["x"] - old["x"], middle["y"] - old["y"]
            distance = (dx * dx + dy * dy) ** 0.5
            along_start = (track[0]["x"] - old["x"]) * dx + (track[0]["y"] - old["y"]) * dy
            along_end = (track[-1]["x"] - old["x"]) * dx + (track[-1]["y"] - old["y"]) * dy
            along = min(along_start, along_end)
            if distance >= 0.095 and along >= 0.075 * distance:
                displaced += 1
            if distance >= 0.06 and along >= 0.04 * distance:
                moderately_displaced += 1
        layout.append(middle if middle.get("observed", True) or middle.get("aligned_while_hidden")
                      else observed[0] if observed else old)

    count = len(reference)
    if visible >= max(2, count - 1) and (
        displaced >= max(2, (count + 2) // 3)
        or (window[1]["time"] - reference_time >= 3.5 and moderately_displaced >= max(3, (count + 1) // 2))
    ):
        return layout
    return None


def build_timeline(samples):
    # Collapse frame-level jitter into stable layouts. IDs remain fixed even
    # when dancers cross, so a transition moves each dancer's own dot.
    if not samples:
        return []
    target_count = max(len(sample["points"]) for sample in samples)
    if target_count < 2:
        return []
    layouts = []
    recent = []
    first_complete = False
    previous_opening = None
    for sample in samples:
        points = sample["points"]
        if not first_complete:
            if len(points) == target_count:
                layouts.append({"time": sample["time"], "points": average_points([points])})
                first_complete = True
            elif not layouts and 2 <= len(points) == target_count - 1:
                ids = {point["track_id"] for point in points}
                if previous_opening is not None:
                    previous_ids = {point["track_id"] for point in previous_opening["points"]}
                    if sample["index"] == previous_opening["index"] + 1 and ids == previous_ids:
                        layouts.append({"time": previous_opening["time"], "points": average_points([previous_opening["points"]])})
                previous_opening = sample
            continue
        if len(points) != target_count:
            recent.clear()
            continue
        if recent and sample["index"] != recent[-1]["index"] + 1:
            recent.clear()
        recent.append(sample)
        recent = recent[-3:]
        committed = False
        for size in (2, 3):
            if len(recent) < size:
                continue
            window = recent[-size:]
            settled = settled_layout(window)
            if settled is None:
                continue
            if layouts:
                reference = layouts[-1]["points"]
                if (formation_distance(reference, settled) <= 0.1
                        and not changed_dancer_order(reference, settled)
                        and not changed_horizontal_alignment(reference, settled)
                        and not changed_group_spacing(reference, settled)):
                    continue
            layouts.append({"time": window[0]["time"], "points": average_points([settled])})
            recent.clear()
            committed = True
            break
        if not committed and layouts and len(recent) == 3:
            settled = settled_horizontal_layout(recent)
            reference = layouts[-1]["points"]
            if settled is not None and (changed_horizontal_alignment(reference, settled)
                                        or changed_dancer_order(reference, settled)
                                        or changed_group_spacing(reference, settled)):
                layouts.append({"time": recent[0]["time"], "points": average_points([settled])})
                recent.clear()
            else:
                moving = moving_group_layout(recent, reference, layouts[-1]["time"])
                if moving is not None:
                    layouts.append({"time": recent[1]["time"], "points": average_points([moving])})
                    recent.clear()
    return remove_brief_reversals(layouts)


def analyze(video_id, root, stage_corners):
    transform = stage_projection(stage_corners)
    if os.name == "posix":
        try:
            os.nice(10)
        except OSError:
            pass
    frames = detector_frames(video_id, root)
    samples = collect_detections(frames, root, stage_corners)
    target_count = choose_target_count(samples)
    samples = track_people(samples, target_count)
    # Use the same floor-plane projection approach as GridStage: dancers' foot
    # locations are transformed using the calibrated four-corner quadrilateral.
    samples = project_samples(samples, transform, root)
    samples = stabilize_tracks(samples)
    formations = build_timeline(samples)
    return {"engine": "formation-v18", "formations": formations}


if __name__ == "__main__":
    import re
    import traceback
    if len(sys.argv) != 4 or not re.fullmatch(r"[A-Za-z0-9_-]{11}", sys.argv[1]):
        raise SystemExit("Invalid video ID")
    root = Path(sys.argv[2])
    try:
        corners = json.loads(sys.argv[3])
        if (not isinstance(corners, list) or len(corners) != 4 or
            not all(isinstance(point, dict) and isinstance(point.get("x"), (int, float)) and
                    isinstance(point.get("y"), (int, float)) and
                    0 <= point["x"] <= 1 and 0 <= point["y"] <= 1 for point in corners)):
            raise ValueError("invalid-stage-corners")
        print(json.dumps(analyze(sys.argv[1], root, corners), separators=(",", ":")))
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
