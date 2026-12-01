!!FP2.0
# PlayStation 3 RSX 2D UI fragment program: modulate sampled texture with vertex color.
TEX R0, f[TEX0], texture[0], 2D;
MULR o[COLR], R0, f[COL0];
END
