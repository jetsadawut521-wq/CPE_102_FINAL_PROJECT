import unittest

import numpy as np

from analyze_formations import build_timeline, choose_target_count, clothing_histogram, measure_motion, remove_brief_reversals, stabilize_tracks, torso_pattern, track_people


class DancerCrossingTests(unittest.TestCase):
    def test_intermediate_motion_tracks_same_outfit_dancers_passing_in_depth(self):
        rng = np.random.default_rng(15)
        texture = rng.integers(40, 225, (28, 24), dtype=np.uint8)
        images = []
        for step in range(5):
            image = np.full((160, 240), 20, np.uint8)
            for x, y in [(95 + 6 * step, 35), (121 - 6 * step, 80)]:
                image[y:y + 28, x:x + 24] = texture
            images.append(image)

        def dancer(x, y):
            center = (x + 12) / 240
            return {"x": center, "y": .75, "box": (center - .06, .15, center + .06, .75),
                    "fallback": {"x": center, "y": .75}, "shape": .2, "score": .9, "appearance": [1.],
                    "torso": np.int32([[x, y], [x + 23, y], [x + 23, y + 27], [x, y + 27]])}

        opening = [dancer(95, 35), dancer(121, 80)]
        measure_motion(opening, images)
        np.testing.assert_allclose([p["motion_x"] for p in opening], [.1, -.1], atol=.012)
        frames = [{"index": 0, "time": 0, "points": opening},
                  {"index": 1, "time": .5, "points": [dancer(97, 80), dancer(119, 35)]}]
        tracked = track_people(frames, 2)[1]["points"]
        self.assertGreater(tracked[0]["x"], tracked[1]["x"])

    def test_monochrome_patterns_keep_ids_during_an_abrupt_exchange(self):
        pose = np.zeros((17, 2), dtype=np.float32)
        pose[[5, 6, 12, 11]] = [[3, 2], [36, 2], [36, 57], [3, 57]]
        yy, xx = np.indices((60, 40))
        patterns = [torso_pattern(np.uint8(50 + 150 * stripes), pose, np.ones(17))
                    for stripes in (xx >= 20, yy >= 30)]
        self.assertIsNone(torso_pattern(np.full((60, 40), 80, np.uint8), pose, np.ones(17)))

        def frame(index, ids):
            return {"index": index, "time": index / 2, "points": [
                {"x": x, "y": .7, "box": (x - .04, .2, x + .04, .7),
                 "fallback": {"x": x, "y": .7}, "shape": .16, "score": .9,
                 "appearance": [1.0], "pattern": patterns[identity]}
                for x, identity in zip((.45, .55), ids)]}

        frames = [frame(0, [0, 1]), frame(1, [1, 0])]
        self.assertEqual([p["x"] for p in track_people(frames, 2)[1]["points"]], [.55, .45])
        # The same print on both dancers must not manufacture a crossing.
        patterns[1] = patterns[0]
        frames = [frame(0, [0, 1]), frame(1, [1, 0])]
        self.assertEqual([p["x"] for p in track_people(frames, 2)[1]["points"]], [.45, .55])

    def test_track_can_rejoin_after_moving_while_hidden(self):
        def dancer(x):
            return {"x": x, "y": .6, "box": (x - .04, .15, x + .04, .63),
                    "fallback": {"x": x, "y": .63}, "shape": .17, "score": .95, "appearance": [1.0]}

        positions = [[.16, .82], [.16, .82], [.82], [.82], [.82], [.50, .82]]
        samples = [{"index": i, "time": i / 2, "points": [dancer(x) for x in xs]}
                   for i, xs in enumerate(positions)]
        front = track_people(samples, 2)[-1]["points"][0]
        self.assertTrue(front["observed"])
        self.assertEqual(front["x"], .50)

    def test_matching_outfits_keep_their_ids_when_crossing_through_an_occlusion(self):
        positions = [[.30, .70], [.37, .63], [.44, .56], [], [], [.35, .65]]
        samples = [
            {"index": i, "time": i / 2, "points": [
                {"x": x, "y": .6, "box": (x - .04, .15, x + .04, .63),
                 "fallback": {"x": x, "y": .63}, "shape": .17, "score": .95,
                 "appearance": [1.0]}
                for x in xs
            ]}
            for i, xs in enumerate(positions)
        ]
        tracked = track_people(samples, 2)
        self.assertTrue(all(not point["observed"] for point in tracked[4]["points"]))
        self.assertEqual(
            [(point["track_id"], point["x"], point["observed"]) for point in tracked[-1]["points"]],
            [(0, .65, True), (1, .35, True)],
        )

    def test_kneeling_ankle_does_not_swap_front_and_back_ids(self):
        def dancer(x, ankle_y, floor_y):
            return {"x": x, "y": ankle_y, "box": (x - .07, .1, x + .07, floor_y),
                    "fallback": {"x": x, "y": floor_y}, "shape": .2, "score": .95,
                    "appearance": [1.0]}

        frames = [
            {"index": 0, "time": 0, "points": [dancer(.48, .76, .8), dancer(.50, .58, .61)]},
            {"index": 1, "time": .5, "points": [dancer(.50, .58, .61), dancer(.48, .55, .79)]},
        ]
        front, rear = track_people(frames, 2)[1]["points"]
        self.assertEqual(front["fallback"]["y"], .79)
        self.assertEqual(rear["fallback"]["y"], .61)

    def test_brief_duplicate_detections_do_not_add_an_extra_dancer(self):
        counts = [5] * 95 + [6] * 5
        self.assertEqual(choose_target_count([{"points": [None] * count} for count in counts]), 5)

    def test_small_in_place_steps_do_not_create_extra_formations(self):
        frames = [
            {"index": i, "time": i / 2, "points": [
                {"x": .15 + .17 * dancer + offset, "y": .55, "track_id": dancer, "observed": True}
                for dancer in range(5)
            ]}
            for i, offset in enumerate([0, 0, .052, .052, 0, 0])
        ]
        self.assertEqual([layout["time"] for layout in build_timeline(frames)], [0.0])

    def test_short_false_order_reversal_is_removed(self):
        def layout(time, xs):
            return {"time": time, "points": [{"x": x, "y": .55} for x in xs]}

        first = layout(0, [.15, .32, .48, .62, .80])
        swapped = layout(1, [.15, .48, .32, .62, .80])
        returned = layout(2, [.15, .32, .48, .62, .80])
        self.assertEqual(remove_brief_reversals([first, swapped, returned]), [first])

    def test_several_small_steps_can_change_the_group_spacing(self):
        before = [.15, .22, .35, .55, .66, .78]
        after = [.10, .17, .35, .60, .71, .83]
        frames = [
            {"index": i, "time": i / 2, "points": [
                {"x": x, "y": .55, "track_id": dancer, "observed": True}
                for dancer, x in enumerate(positions)
            ]}
            for i, positions in enumerate([before, before, after, after])
        ]
        self.assertEqual([layout["time"] for layout in build_timeline(frames)], [0.0, 1.0])

    def test_continuous_group_movement_updates_without_a_stationary_frame(self):
        for moving_count, expected in [(3, [0.0, 1.5]), (1, [0.0])]:
            frames = []
            for i, offset in enumerate([0, 0, .09, .14, .20]):
                points = [
                    {"x": .1 + .11 * dancer, "y": .3 + (offset if dancer < moving_count else 0),
                     "track_id": dancer, "observed": True}
                    for dancer in range(6)
                ]
                frames.append({"index": i, "time": i / 2, "points": points})
            self.assertEqual([layout["time"] for layout in build_timeline(frames)], expected)

    def test_opening_layout_can_start_while_the_group_is_moving(self):
        count_by_frame = [0, 5, 5, 6, 6, 6]
        samples = [
            {"index": i, "time": i / 2, "points": [
                {"x": x, "y": .5, "box": (x - .02, .1, x + .02, .5),
                 "shape": .1, "score": .95, "fallback": {"x": x, "y": .5},
                 "appearance": [float(track_id == j) for j in range(6)]}
                for track_id in range(count) for x in [.1 * track_id + .08 * i]
            ]}
            for i, count in enumerate(count_by_frame)
        ]
        timeline = build_timeline(track_people(samples, 6))
        self.assertEqual([layout["time"] for layout in timeline], [.5, 1.5])
        self.assertEqual([len(layout["points"]) for layout in timeline], [5, 6])
        self.assertEqual([point["track_id"] for point in timeline[0]["points"]], list(range(5)))

    def test_rear_dancer_can_establish_alignment_before_reappearing(self):
        for depth, expected in [(.44, [0.0, 1.5]), (.66, [0.0])]:
            with self.subTest(depth=depth):
                samples = [
                    {"index": i, "time": i / 2, "points": [
                        {"x": .48, "y": .62, "track_id": 0, "observed": True},
                        {"x": rear_x, "y": depth, "track_id": 1, "observed": i < 3},
                        {"x": .82, "y": .59, "track_id": 2, "observed": True},
                    ]}
                    for i, rear_x in enumerate([.29, .29, .39, .39, .39, .39])
                ]
                timeline = build_timeline(stabilize_tracks(samples))
                self.assertEqual([layout["time"] for layout in timeline], expected)
                if len(expected) > 1:
                    rear = timeline[1]["points"][1]
                    self.assertEqual((rear["x"], rear["y"]), (.48, depth))

    def test_alignment_survives_an_occluded_dancer_and_shifting_feet(self):
        # Rounded tracks from the recording, around the short middle layout.
        frames = [
            [(22, 44), (40, 49), (53, 41), (69, 48)],
            [(22, 44), (40, 50), (53, 42), (67, 48)],
            [(23, 42), (52, 46), (72, 44), None],
            [(23, 35), (53, 46), (75, 42), (49, 34)],
            [(23, 43), (53, 46), (76, 42), (48, 38)],
        ]
        samples = [
            {"index": i, "time": i / 2, "points": [
                {"x": xy[0] / 100 if xy else .52, "y": xy[1] / 100 if xy else .38,
                 "track_id": track_id, "observed": xy is not None}
                for track_id, xy in enumerate(frame)
            ]}
            for i, frame in enumerate(frames)
        ]
        timeline = build_timeline(samples)
        self.assertEqual([layout["time"] for layout in timeline], [0.0, 1.0])
        self.assertAlmostEqual(timeline[1]["points"][3]["x"], .485)

    def test_short_front_back_alignment_is_kept_between_other_formations(self):
        samples = [
            {"index": i, "time": i / 2, "points": [
                {"x": x, "y": y, "track_id": track_id, "observed": True}
                for track_id, (x, y) in enumerate([(.18, .6), (.44, .5), (moving_x, .64), (.85, .6)])
            ]}
            for i, moving_x in enumerate([.60, .60, .54, .475, .46, .53, .60, .60])
        ]
        timeline = build_timeline(samples)
        self.assertEqual([layout["time"] for layout in timeline], [0.0, 1.5, 3.0])
        self.assertAlmostEqual(timeline[1]["points"][2]["x"], .4675)

    def test_alternating_steps_confirm_the_new_mark_without_waiting_for_still_feet(self):
        positions = [.75, .75, .63, .50, .38, .30, .38, .30]
        samples = [
            {"index": i, "time": float(i), "points": [
                {"x": x, "y": .6, "track_id": track_id, "observed": True}
                for track_id, x in enumerate([.10, .18, .23, moving_x])
            ]}
            for i, moving_x in enumerate(positions)
        ]
        timeline = build_timeline(samples)
        self.assertEqual([layout["time"] for layout in timeline], [0.0, 4.0])
        self.assertAlmostEqual(timeline[-1]["points"][-1]["x"], .34)

    def test_layout_waits_for_the_last_dancer_to_finish_walking(self):
        positions = [.70, .70, .59, .49, .39, .32, .32]
        samples = [
            {"index": i, "time": float(i), "points": [
                {"x": x, "y": .6, "track_id": track_id, "observed": True}
                for track_id, x in enumerate([.10, .18, .25, moving_x])
            ]}
            for i, moving_x in enumerate(positions)
        ]
        timeline = build_timeline(samples)
        self.assertEqual([layout["time"] for layout in timeline], [0.0, 5.0])
        self.assertEqual(timeline[-1]["points"][-1]["x"], .32)

    def test_two_pairs_switch_places_without_changing_the_shape(self):
        appearances = []
        for shorts in [(24, 35, 60), (25, 130, 175), (135, 195, 215), (20, 20, 23)]:
            image = np.full((100, 40, 3), 240, dtype=np.uint8)
            image[48:68, :] = shorts
            appearances.append(clothing_histogram(image, (0, 0, 1, 1), [(17, 51), (23, 51)]))

        def frame(index, positions, observed_ids=range(4)):
            return {"index": index, "time": float(index), "points": [
                {"x": positions[i], "y": .6, "box": (positions[i] - .02, .1, positions[i] + .02, .65),
                 "shape": .1, "score": .95, "fallback": {"x": positions[i], "y": .6},
                 "appearance": appearances[i]} for i in observed_ids
            ]}

        before = [.20, .26, .70, .76]
        after = [.26, .20, .76, .70]
        samples = [frame(0, before), frame(1, before),
                   frame(2, [.24, .22, .74, .72], [0, 2]), frame(3, after), frame(4, after)]
        tracked = track_people(samples, 4)
        self.assertEqual([point["x"] for point in tracked[-1]["points"]], after)
        self.assertEqual([point["track_id"] for point in tracked[-1]["points"]], [0, 1, 2, 3])
        timeline = build_timeline(tracked)
        self.assertEqual([layout["time"] for layout in timeline], [0.0, 3.0])
        self.assertEqual([point["x"] for point in timeline[-1]["points"]], after)


if __name__ == "__main__":
    unittest.main()
