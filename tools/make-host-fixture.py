#!/usr/bin/env python3
"""Create a new directory of 120 small fictional exports for testing a server installation.

Each export holds a two-message transcript and one attachment. The destination must not exist.
"""
import argparse
from pathlib import Path
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('destination',type=Path)
args=parser.parse_args()
args.destination.mkdir(mode=0o700,parents=False,exist_ok=False)
for i in range(120):
    folder=args.destination/f'Fictional export {i:03}'
    folder.mkdir(mode=0o700)
    (folder/'_chat.txt').write_text(f'[13/08/2026, 09:00] Test Person: archive-{i:03}\n[13/08/2026, 09:01] Test Person: <attached: note.txt>\n',encoding='utf-8')
    (folder/'note.txt').write_text('Fictional host acceptance attachment.\n',encoding='utf-8')
print(f'Created 120 fictional exports in {args.destination}. No PHP was run.')
