# Asphalt missing at bends and junctions

Where two ways meet at a bend the junction polygon cut the outer corner off; sharp bends lost whole cross-sections. The outside of a bend is now rounded (`junctionBoundary()`), every arm reaches its node (`withArmStubs()`), and only the folded side of a ribbon is drawn together (`unfoldJoints()`).

`before-*` (deployed game) / `after-*`, same camera, named by position (`m` = minus); `scenes.json` has the scenes.
Sampled along every road at 0.5 m: places with missing asphalt 190 -> 149, the largest from about 200 samples to 39 ((-2113, -8262), beyond the pass). Those left are nearly all ends of ways, a few samples each.
