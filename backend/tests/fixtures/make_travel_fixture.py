"""Builds demo_travel.xlsx: a small MADE-UP travel routine with the same tab layout as a real one.

Every name, note and number here is invented for tests. Never paste real program content in.

    .\\.venv\\Scripts\\python backend\\tests\\fixtures\\make_travel_fixture.py
"""

from pathlib import Path

import openpyxl

from tests.fixtures.make_program_fixture import DASH, sheet

OUT = Path(__file__).with_name("demo_travel.xlsx")


def build() -> openpyxl.Workbook:
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    sheet(
        wb,
        "Demo Travel Routine",
        [
            ["DEMO TRAVEL ROUTINE"],
            ["Made-up data for tests."],
            None,
            ["A made-up paragraph about the routine."],
            None,
            [f"PART 1 {DASH} WARM-UP (demo)"],
            ["#", "Movement", "Dose", "Pattern", "Notes / Cues"],
            ["1", "Demo Wake-up Sequence (short)", "1 round", "Hips", "Demo warm-up cue."],
            ["2", "Demo Swings + demo pulls", "15 each", "Shoulders", "Demo."],
            None,
            [
                f"PART 2 {DASH} MAIN CIRCUIT | 3 ROUNDS | 30 s work / 15 s rest "
                "| 1 min between rounds"
            ],
            ["#", "Movement", "Reps / Time", "Pattern", "Notes / Cues"],
            ["1", "Demo Strap Row", "9-11", "PULL", "Demo strap cue."],
            ["2", "Demo Incline Push (desk)", "5-7", "PUSH", "Demo push cue."],
            ["3", "Demo Prone Fan", "6 each way", "PULL", "Demo fan cue."],
            [
                "4",
                f"Core {DASH} rotate each round",
                "see note",
                "CORE",
                "Round 1: Demo Pallof Press, 9/side easy. Round 2: Demo Plank, 35 s. "
                "Round 3: Demo Side Bridge, 12 s/side. Made-up closing words.",
            ],
            ["Short on time? Do movements 1 and 4 only. Made-up."],
            None,
            [f"PART 3 {DASH} COOL-DOWN (demo)"],
            ["#", "Movement", "Dose", "Target", "Notes / Cues"],
            ["1", "Demo Reach (seated)", "2 x 20 s", "Mid-back", "Demo reach cue."],
        ],
    )
    sheet(
        wb,
        "Setup & Demo",
        [
            ["SETUP (demo)"],
            ["Made-up."],
            None,
            [f"DEMO STRAP ROW {DASH} SETUP"],
            ["Step", "What to do", "Why"],
            ["1. Demo check", "Made-up step one.", "Made-up."],
            ["2. Demo pull", "Made-up step two.", "Made-up."],
            None,
            [f"DEMO STRAP ROW ALTERNATIVES, BEST FIRST {DASH} ROW ALTERNATIVES"],
            ["Alternative", "How to do it", "Why it ranks here"],
            ["1. Demo Bag Row", "Made-up how, 7-9 per side.", "Made-up why."],
            ["2. Demo Row", "Made-up: already in the demo library.", "Made-up."],
            ["3. Twice the Demo Prone Fan", "Made-up.", "Made-up."],
            ["4. Demo Local Gym", "Made-up.", "Made-up."],
            ["A made-up paragraph under the table."],
            None,
            ["PACKING (weighs a made-up amount)"],
            ["Item", "Use", "Notes"],
            ["Demo band", "Made-up.", "Made-up."],
            None,
            [f"OFF THE LIST {DASH} DEMO"],
            ["Do not do", "Reason", "Do this instead"],
            ["Demo Leaps, demo skips", f"Demo joint {DASH} made-up reason.", "Demo walk."],
            ["Demo Bench Drop", "Made-up reason without a body part.", "Demo Incline Push."],
            ["Demo Row", "Made-up: in the program, so not excluded.", "Nothing."],
            ["Demo Shrug", "Made-up: already excluded by the demo program.", "Nothing."],
        ],
    )
    return wb


if __name__ == "__main__":
    build().save(OUT)
    print(f"Wrote {OUT}")
