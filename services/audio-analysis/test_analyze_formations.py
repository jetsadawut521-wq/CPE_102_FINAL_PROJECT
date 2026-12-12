"""Tests for the formation tracker using synthetic dancers with known paths."""
import unittest

import numpy as np

import analyze_formations as af

FPS = af.TRACK_FPS


def outfit(seed):
    rng = np.random.default_rng(seed)
    vector = rng.random(32)
    vector[:16] /= vector[:16].sum()
    vector[16:] /= vector[16:].sum()
    return vector


def detection(x, y, appearance, rng, jitter=0.006, score=0.8):
    fx, fy = x + rng.normal(0, jitter), y + rng.normal(0, jitter)
    noisy = np.clip(appearance + rng.normal(0, 0.01, appearance.shape), 0, None)
    return {"floor": (fx, fy), "x": fx, "y": fy, "score": score,
            "box": (fx - 0.03, fy - 0.3, fx + 0.03, fy), "appearance": noisy}


def run(paths, outfits, seconds, seed=0, hidden=lambda person, t: False):
    """paths: person -> f(t) -> (x, y) or None (off picture)."""
    rng = np.random.default_rng(seed)
    samples = []
    for index in range(int(seconds * FPS)):
        t = index / FPS
        detections = []
        for person, path in enumerate(paths):
            position = path(t)
            if position is None or hidden(person, t):
                continue
            detections.append(detection(*position, outfits[person], rng))
        rng.shuffle(detections)
        samples.append({"index": index, "time": t, "detections": detections})
    target = af.choose_target_count(samples)
    tracklets = af.build_tracklets(samples)
    identities = af.build_identities(tracklets, target, len(samples))
    people = af.smooth_paths(af.person_paths(identities, samples))
    holds = af.merge_holds(af.find_holds(people, len(samples)))
    return samples, identities, people, af.formation_timeline(holds, identities)


def owner_of(identity, paths, seconds):
    """Which true person this identity follows, and how often it is right."""
    votes = []
    for tracklet in identity["tracklets"]:
        for index, det in tracklet["observations"]:
            t = index / FPS
            truth = [(person, p(t)) for person, p in enumerate(paths) if p(t) is not None]
            nearest = min(truth, key=lambda item: af._distance(item[1], det["floor"]))[0]
            votes.append(nearest)
    best = max(set(votes), key=votes.count)
    return best, votes.count(best) / len(votes)


def still(x, y):
    return lambda t: (x, y)


class FormationTrackerTests(unittest.TestCase):
    def test_dancing_in_place_keeps_one_formation_and_owners(self):
        # Four dancers stay on their marks with foot jitter for 20 s.
        paths = [still(0.2, 0.5), still(0.4, 0.5), still(0.6, 0.5), still(0.8, 0.5)]
        outfits = [outfit(i) for i in range(4)]
        _, identities, _, formations = run(paths, outfits, 20)
        self.assertEqual(len(identities), 4)
        self.assertEqual(len(formations), 1, "small foot moves must not create new formations")
        for identity in identities:
            self.assertGreater(owner_of(identity, paths, 20)[1], 0.99)

    def test_same_clothes_dancers_crossing_keep_their_dots(self):
        # Two dancers in identical outfits swap sides between t=6 and t=9.
        def mover(a, b):
            return lambda t: (a if t < 6 else b if t > 9 else a + (b - a) * (t - 6) / 3, 0.5)
        paths = [mover(0.3, 0.7), mover(0.7, 0.3), still(0.5, 0.8)]
        same = outfit(1)
        outfits = [same, same.copy(), outfit(9)]
        _, identities, people, formations = run(paths, outfits, 15)
        self.assertEqual(len(identities), 3)
        owners = sorted(owner_of(identity, paths, 15)[0] for identity in identities)
        self.assertEqual(owners, [0, 1, 2], "each dot follows exactly one person")
        for identity in identities:
            self.assertGreater(owner_of(identity, paths, 15)[1], 0.97)
        self.assertEqual(len(formations), 2, "before and after the swap")

    def test_walk_out_and_back_shows_grey_frozen_dot(self):
        # Dancer 2 walks off the right edge at t=5, comes back at t=12.
        def leaver(t):
            if t < 4:
                return (0.7, 0.5)
            if t < 5:
                return (0.7 + 0.2 * (t - 4), 0.5)
            if t < 12:
                return None
            if t < 13:
                return (0.9 - 0.2 * (t - 12), 0.5)
            return (0.7, 0.5)
        paths = [still(0.2, 0.5), still(0.45, 0.5), leaver]
        outfits = [outfit(i) for i in range(3)]
        _, identities, people, formations = run(paths, outfits, 20)
        self.assertEqual(len(identities), 3)
        leaving = next(i for i, identity in enumerate(identities) if owner_of(identity, paths, 20)[0] == 2)
        self.assertEqual(owner_of(identities[leaving], paths, 20)[1], 1.0, "comes back as the same person")
        away = [index for index in range(len(people[leaving]["present"])) if not people[leaving]["present"][index]]
        self.assertTrue(away and abs(away[0] / FPS - 5) < 1 and abs(away[-1] / FPS - 12) < 1)
        frozen = {people[leaving]["positions"][index] for index in away}
        self.assertEqual(len(frozen), 1, "grey dot stays where the dancer left")
        absent_formations = [f for f in formations if any(p.get("absent") for p in f["points"])]
        self.assertTrue(absent_formations)
        self.assertTrue(all(len(f["points"]) == 3 for f in formations), "every formation shows every dancer")

    def test_brief_occlusion_is_not_an_exit(self):
        # Dancer 1 is hidden behind dancer 0 for 1.5 s in the middle of the stage.
        paths = [still(0.5, 0.7), still(0.5, 0.4), still(0.3, 0.5)]
        outfits = [outfit(i) for i in range(3)]
        _, identities, people, formations = run(paths, outfits, 12,
                                                hidden=lambda person, t: person == 1 and 5 <= t < 6.5)
        self.assertEqual(len(identities), 3)
        self.assertTrue(all(all(person["present"]) for person in people))
        self.assertEqual(len(formations), 1)

    def test_real_move_creates_a_new_formation(self):
        # Everyone shifts 0.25 to the left at t=8 and holds.
        def shifting(x):
            return lambda t: (x if t < 8 else x - 0.25 if t > 10 else x - 0.25 * (t - 8) / 2, 0.5)
        paths = [shifting(0.4), shifting(0.6), shifting(0.8)]
        outfits = [outfit(i) for i in range(3)]
        _, _, _, formations = run(paths, outfits, 18)
        self.assertEqual(len(formations), 2)
        self.assertLess(abs(formations[1]["time"] - 10), 1.0)

    def test_crossing_in_depth_with_hidden_rear_dancer(self):
        # Same outfits; front dancer (y=0.7) passes the rear one (y=0.5); the rear
        # dancer is hidden for ~1 s while they overlap in the picture.
        def mover(a, b, y):
            return lambda t: (a if t < 6 else b if t > 10 else a + (b - a) * (t - 6) / 4, y)
        paths = [mover(0.25, 0.75, 0.5), mover(0.75, 0.25, 0.7), still(0.5, 0.25)]
        same = outfit(4)
        for seed in range(6):
            _, identities, _, _ = run(paths, [same, same.copy(), outfit(8)], 16, seed=seed,
                                      hidden=lambda person, t: person == 0 and 7.5 <= t < 8.5)
            self.assertEqual(len(identities), 3)
            for identity in identities:
                self.assertGreater(owner_of(identity, paths, 16)[1], 0.97, f"seed {seed}")

    def test_person_cut_off_by_camera_zoom_stays_coloured(self):
        # Dancer 2 stands at the right side; the camera zooms in (view shows only
        # the middle) from t=5 to t=10, so they are not detected then.
        paths = [still(0.35, 0.5), still(0.5, 0.5), still(0.86, 0.5)]
        outfits = [outfit(i) for i in range(3)]
        rng = np.random.default_rng(3)
        samples = []
        for index in range(int(15 * FPS)):
            t = index / FPS
            zoomed = 5 <= t < 10
            view = [(0.25, 0.2), (0.75, 0.2), (0.75, 0.9), (0.25, 0.9)] if zoomed else [(0, 0), (1, 0), (1, 1), (0, 1)]
            detections = []
            for person, path in enumerate(paths):
                if zoomed and person == 2:
                    continue
                det = detection(*path(t), outfits[person], rng)
                det["reference"] = det["floor"]  # image == stage here
                detections.append(det)
            samples.append({"index": index, "time": t, "detections": detections, "view": view})
        identities = af.build_identities(af.build_tracklets(samples), af.choose_target_count(samples), len(samples))
        people = af.person_paths(identities, samples)
        self.assertEqual(len(identities), 3)
        self.assertTrue(all(all(person["present"]) for person in people), "out of shot is not off stage")


class CameraTests(unittest.TestCase):
    def test_recovers_zoom_and_pan_from_background(self):
        import tempfile
        from pathlib import Path
        import cv2

        rng = np.random.default_rng(5)
        background = cv2.GaussianBlur(rng.integers(0, 255, (540, 960), dtype=np.uint8), (0, 0), 2)
        background = cv2.cvtColor(background, cv2.COLOR_GRAY2BGR)
        zoom, shift = 1.15, (-40, 15)
        # Frame 1 = frame 0 zoomed about the centre and shifted (pixels).
        matrix = cv2.getRotationMatrix2D((480, 270), 0, zoom)
        matrix[:, 2] += shift
        moved = cv2.warpAffine(background, matrix, (960, 540))
        with tempfile.TemporaryDirectory() as folder:
            paths = [Path(folder) / "000001.jpg", Path(folder) / "000002.jpg"]
            cv2.imwrite(str(paths[0]), background)
            cv2.imwrite(str(paths[1]), moved)
            samples = [{"detections": []}, {"detections": []}]
            camera, moved_frames = af.measure_camera(paths, samples, 0)
        self.assertEqual(moved_frames, 1)
        # A point in frame 1 must map back to where it was in frame 0.
        x0, y0 = 0.3, 0.6
        x1 = (zoom * (x0 * 960 - 480) + 480 + shift[0]) / 960
        y1 = (zoom * (y0 * 540 - 270) + 270 + shift[1]) / 540
        back = af.transform_point(camera[1], x1, y1)
        self.assertAlmostEqual(back[0], x0, delta=0.01)
        self.assertAlmostEqual(back[1], y0, delta=0.01)

    def test_floor_margin_is_generous_in_front_and_strict_at_the_back(self):
        self.assertTrue(af.on_floor(0.5, 1.2))    # feet below the marked front edge
        self.assertTrue(af.on_floor(-0.03, 0.5))  # just past the side edge
        self.assertFalse(af.on_floor(0.5, -0.1))  # behind the back edge (wall / mirror)
        self.assertFalse(af.on_floor(1.3, 0.5))


if __name__ == "__main__":
    unittest.main()
