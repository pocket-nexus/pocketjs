!!FP2.0
# PlayStation 3 RSX 3D Atmospheric Sky Dome Fragment Program (zero inline literals + sRGB gamma).
#var float4 uSkyZenith  :  : c[0] : -1 : 1
#var float4 uSkyHorizon :  : c[1] : -1 : 1
#var float4 uSkyGround  :  : c[2] : -1 : 1
#var float4 uSunDir     :  : c[3] : -1 : 1
#var float4 uSunCol     :  : c[4] : -1 : 1
#var float4 uSkyK0      :  : c[5] : -1 : 1
#var float4 uSkyK1      :  : c[6] : -1 : 1
# uSkyK0 = (0.0, 1.0, 0.0001, 0.35), uSkyK1 = (14.0, 180.0, 0.0, 1.0)
MOV R8, c[5];
MOV R9, c[6];
DP3 R0.w, f[TEX0], f[TEX0];
MAX R0.w, R0.w, R8.z;
RSQ R0.w, R0.w;
MUL R0.xyz, f[TEX0], R0.w;
MAX R1.x, R0.y, R8.x;
MIN R1.x, R1.x, R8.y;
MAX R1.y, R1.x, R8.z;
RSQ R1.z, R1.y;
MUL R1.x, R1.x, R1.z;
MOV R5, c[0];
MOV R6, c[1];
LRP R2.xyz, R1.x, R5, R6;
MAX R1.w, -R0.y, R8.x;
MIN R1.w, R1.w, R8.y;
MAX R3.y, R1.w, R8.z;
RSQ R3.z, R3.y;
MUL R1.w, R1.w, R3.z;
MOV R7, c[2];
LRP R3.xyz, R1.w, R7, R6;
SGE R4.x, R0.y, R8.x;
LRP R2.xyz, R4.x, R2, R3;
MOV R5, c[3];
DP3 R4.y, R0, R5;
MAX R4.y, R4.y, R8.z;
POW R4.z, R4.y, R9.x;
POW R4.w, R4.y, R9.y;
MAD R4.z, R4.z, R8.w, R4.w;
MOV R6, c[4];
MAD R2.xyz, R6, R4.z, R2;
MAX R2.xyz, R2, R8.z;
MIN R2.xyz, R2, R8.y;
RSQ R3.x, R2.x;
RSQ R3.y, R2.y;
RSQ R3.z, R2.z;
MUL R2.xyz, R2, R3;
MOV R2.w, R8.y;
MOVR o[COLR], R2;
END
