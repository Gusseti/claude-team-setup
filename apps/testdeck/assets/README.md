# Onest

`Onest.ttf` is the variable font Onest 2.001 (weights 100 to 900) from https://github.com/google/fonts, folder
`ofl/onest`, under the SIL Open Font License 1.1 (`OFL.txt`).

It is a modified copy: the ten digits point at the font's own tabular figures (feature `tnum`), because egui has no
switch for font features and a running clock with proportional digits jumps every second. Nothing else was changed. To
make it again from the upstream file, with fontTools:

```python
from fontTools.ttLib import TTFont
f = TTFont("Onest[wght].ttf")
names = dict(zip("0123456789", "zero one two three four five six seven eight nine".split()))
for table in f["cmap"].tables:
    for digit, name in names.items():
        if ord(digit) in table.cmap:
            table.cmap[ord(digit)] = name + ".tf"
f.save("Onest.ttf")
```
