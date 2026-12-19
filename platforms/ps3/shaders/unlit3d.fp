!!FP2.0
# PlayStation 3 RSX 3D Unlit / Soft Glowing Point Sprite Fragment Program (zero inline literals).
#var float4 uUnlitParams :  : c[0] : -1 : 1
#var float4 uUnlitK0     :  : c[1] : -1 : 1
# uUnlitParams = (isSprite, 0.5, 0.0, 1.0)
# uUnlitK0     = (2.0, -1.0, 0.55, 0.0)
MOV R4, c[0];
MOV R5, c[1];
MUL R0.xy, f[TEX0], R5.x;
ADD R0.xy, R0, R5.y;
MUL R1.x, R0.x, R0.x;
MAD R1.x, R0.y, R0.y, R1.x;
ADD R1.y, R4.w, -R1.x;
MAX R1.y, R1.y, R4.z;
MUL R1.z, R1.y, R1.y;
SGE R2.x, R4.x, R4.y;
LRP R2.y, R2.x, R1.z, R4.w;
MOV R3, f[COL0];
MUL R3.w, R3.w, R2.y;
MUL R1.w, R1.z, R1.z;
MUL R1.w, R1.w, R2.x;
MAD R3.xyz, R1.w, R5.z, R3;
MOVR o[COLR], R3;
END
