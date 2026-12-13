#!/usr/bin/env python3
"""生成 UP09 混淆字段的引用上下文报告。

输入 JAR / 反编译基准只读；输出只写入 original/reverse-engineering/notes。
"""

import os
from pathlib import Path as _ScriptPath

os.chdir(_ScriptPath(__file__).resolve().parents[3])

from pathlib import Path
import re

src = Path('original/reverse-engineering/decompiled/up09/a.java')
lines = src.read_text(encoding='utf-8').splitlines()
out = Path('original/reverse-engineering/notes/state-traces')
out.mkdir(parents=True, exist_ok=True)

# 编号固定在报告上，避免大小写相近的字段覆盖彼此，也让调整列表顺序时路径保持稳定。
reports = [
    (1, 'A'),
    (2, 'B'),
    (3, 'C'),
    (4, 'D'),
    (5, 'E'),
    (6, 'F'),
    (7, 'G'),
    (8, 'H'),
    (9, 'I'),
    (10, 'J'),
    (11, 'an'),
    (12, 'bU'),
    (13, 'bV'),
    (14, 'bW'),
    (15, 'bn'),
    (16, 'bh'),
    (17, 'bi'),
    (18, 'bj'),
    (19, 'bk'),
    (20, 'bl'),
    (21, 'bm'),
    (22, 'bo'),
    (23, 'cV'),
    (24, 'cW'),
    (25, 'cX'),
    (26, 'cY'),
    (27, 'cZ'),
    (28, 'aN'),
    (29, 'aO'),
    (30, 'aT'),
    (31, 'bc'),
    (32, 'bd'),
    (33, 'be'),
    (34, 'bf'),
    (35, 'bg'),
    (36, 'de'),
    (37, 'df'),
    (38, 'dg'),
    (39, 'dO'),
    (40, 'dP'),
    (41, 'dQ'),
    (42, 'eB'),
    (43, 'eg'),
    (44, 'ac'),
    (45, 'ad'),
    (46, 'ae'),
    (47, 'bA'),
    (48, 'bB'),
    (49, 'bw'),
    (50, 'bx'),
    (51, 'by'),
    (52, 'bz'),
    (53, 'cf'),
    (54, 'cg'),
    (55, 'ch'),
]

if len({number for number, _ in reports}) != len(reports):
    raise ValueError('报告编号重复')
if len({symbol for _, symbol in reports}) != len(reports):
    raise ValueError('字段符号重复')

for number, symbol in reports:
    pattern = re.compile(rf'\bthis\.{re.escape(symbol)}\b')
    chunks = []
    for i, line in enumerate(lines):
        if not pattern.search(line):
            continue
        start = max(0, i - 4)
        end = min(len(lines), i + 5)
        chunks.append((i + 1, lines[start:end]))

    with (out / f'{number:03d}-{symbol}.md').open('w', encoding='utf-8') as f:
        f.write(f'# `a.{symbol}` 引用上下文\n\n')
        f.write('机械摘录自 `decompiled/up09/a.java`，仅用于逆向定位，不代表语义命名。\n\n')
        for line_no, chunk in chunks:
            f.write(f'## L{line_no}\n\n```java\n')
            f.write('\n'.join(chunk))
            f.write('\n```\n\n')

