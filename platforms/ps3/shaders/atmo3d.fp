!!FP2.0
# PlayStation 3 RSX Outer Volumetric Rayleigh + Twilight Atmosphere Halo (BackSide Additive).
#var float4 uCamPos  :  : c[0] : -1 : 1
#var float4 uSunDir  :  : c[1] : -1 : 1
#var float4 uAtmoDay :  : c[2] : -1 : 1
#var float4 uAtmoTwi :  : c[3] : -1 : 1
#var float4 uK0      :  : c[4] : -1 : 1
#var float4 uK1      :  : c[5] : -1 : 1
MOV R11, c[4];
MOV R12, c[5];
DP3 R1.w, f[TEX2], f[TEX2];
MAX R1.w, R1.w, R11.w;
RSQ R1.w, R1.w;
MUL R1.xyz, f[TEX2], R1.w;
MOV R10, c[0];
MOV R9, f[TEX1];
ADD R2.xyz, R10, -R9;
DP3 R2.w, R2, R2;
MAX R2.w, R2.w, R11.w;
RSQ R2.w, R2.w;
MUL R2.xyz, R2, R2.w;
DP3 R3.x, R2, -R1;
MAX R3.x, R3.x, R11.x;
MUL R3.x, R3.x, R12.x;
MIN R3.x, R3.x, R11.y;
MUL R3.y, R3.x, R3.x;
MUL R3.x, R3.y, R3.x;
MOV R9, c[1];
DP3 R4.x, R1, R9;
ADD R4.y, R4.x, R12.y;
MUL R4.y, R4.y, R12.z;
MAX R4.y, R4.y, R11.x;
MIN R4.y, R4.y, R11.y;
ADD R4.z, R11.y, -R4.y;
MUL R4.w, R4.y, R4.z;
ADD R4.w, R4.w, R4.w;
ADD R4.w, R4.w, R4.w;
MOV R5, c[2];
MOV R6, c[3];
MUL R4.w, R4.w, R6.w;
LRP R5.xyz, R4.w, R6, R5;
MUL R3.z, R3.x, R4.y;
MUL R3.z, R3.z, R12.w;
MUL R5.xyz, R5, R3.z;
MOV R5.w, R3.z;
MOVR o[COLR], R5;
END
