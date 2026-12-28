!!FP2.0
# PlayStation 3 RSX "Living Earth" Shader (2K NASA Blue Marble + Black Marble City Lights
# + Sobel Mountain Relief Normal Map + Ocean Sun-Glint + Cloud Shadow + Rayleigh/Twilight Limb).
#var float4 uCamPos  :  : c[0] : -1 : 1
#var float4 uSunDir  :  : c[1] : -1 : 1
#var float4 uSunCol  :  : c[2] : -1 : 1
#var float4 uAtmoDay :  : c[3] : -1 : 1
#var float4 uAtmoTwi :  : c[4] : -1 : 1
#var float4 uK0      :  : c[5] : -1 : 1
#var float4 uK1      :  : c[6] : -1 : 1
#var float4 uK2      :  : c[7] : -1 : 1
#var float4 uK3      :  : c[8] : -1 : 1
#var float4 uK4      :  : c[9] : -1 : 1
#var sampler2D uDay    :  : texunit 0 : -1 : 1
#var sampler2D uBRC    :  : texunit 2 : -1 : 1
#var sampler2D uNight  :  : texunit 3 : -1 : 1
#var sampler2D uNormal :  : texunit 4 : -1 : 1
MOV R11, c[5];
MOV R12, c[6];
TEX R0, f[TEX0], texture[0], 2D;
MUL R0.xyz, R0, R0;
TEX R3, f[TEX0], texture[2], 2D;
MAD R7.x, R3.z, -R11.z, R11.y;
MUL R0.xyz, R0, R7.x;
DP3 R1.w, f[TEX2], f[TEX2];
MAX R1.w, R1.w, R11.w;
RSQ R1.w, R1.w;
MUL R1.xyz, f[TEX2], R1.w;
TEX R5, f[TEX0], texture[4], 2D;
MAD R5.xyz, R5, R12.x, -R11.y;
MOV R6, f[TEX5];
MOV R7, f[TEX6];
MUL R6.xyz, R6, R5.x;
MAD R6.xyz, R7, R5.y, R6;
MAD R2.xyz, R1, R5.z, R6;
DP3 R2.w, R2, R2;
MAX R2.w, R2.w, R11.w;
RSQ R2.w, R2.w;
MUL R2.xyz, R2, R2.w;
MOV R10, c[0];
MOV R9, f[TEX1];
ADD R4.xyz, R10, -R9;
DP3 R4.w, R4, R4;
MAX R4.w, R4.w, R11.w;
RSQ R4.w, R4.w;
MUL R4.xyz, R4, R4.w;
MOV R9, c[1];
DP3 R5.x, R1, R9;
DP3 R5.y, R2, R9;
MAX R5.y, R5.y, R11.x;
ADD R5.z, R5.x, R12.z;
MUL R5.z, R5.z, R12.w;
MAX R5.z, R5.z, R11.x;
MIN R5.z, R5.z, R11.y;
ADD R5.w, R11.y, -R5.z;
MUL R6.x, R5.z, R5.w;
ADD R6.x, R6.x, R6.x;
ADD R6.x, R6.x, R6.x;
MOV R8, c[9];
ADD R6.y, R8.y, -R5.x;
MUL R6.y, R6.y, R8.z;
MAX R6.y, R6.y, R11.x;
MIN R6.y, R6.y, R11.y;
MUL R6.y, R6.y, R6.y;
DP3 R6.z, R1, R4;
MAX R6.z, R6.z, R11.x;
MIN R6.z, R6.z, R11.y;
ADD R6.w, R11.y, -R6.z;
MUL R7.w, R6.w, R6.w;
MUL R6.w, R7.w, R6.w;
ADD R7.xyz, R9, R4;
DP3 R7.w, R7, R7;
MAX R7.w, R7.w, R11.w;
RSQ R7.w, R7.w;
MUL R7.xyz, R7, R7.w;
DP3 R7.w, R2, R7;
MAX R7.w, R7.w, R11.w;
POW R7.x, R7.w, R8.w;
ADD R7.y, R11.y, -R3.y;
MUL R7.y, R7.y, R7.y;
MUL R7.x, R7.x, R7.y;
MUL R7.x, R7.x, R5.y;
MUL R7.x, R7.x, R8.x;
MOV R9, c[2];
MUL R8.xyz, R0, R5.y;
MAD R8.xyz, R8, R9, R11.x;
MAD R8.xyz, R9, R7.x, R8;
MOV R7, c[7];
MAD R8.xyz, R0, R7.w, R8;
TEX R0, f[TEX0], texture[3], 2D;
MUL R0.xyz, R0, R0;
MUL R0.xyz, R0, R7;
MAD R7.w, R3.z, -R11.z, R11.y;
MUL R6.y, R6.y, R7.w;
MAD R8.xyz, R0, R6.y, R8;
MOV R4, c[3];
MOV R1, c[4];
MUL R6.x, R6.x, R1.w;
LRP R4.xyz, R6.x, R1, R4;
MUL R6.w, R6.w, R5.z;
MUL R6.w, R6.w, R4.w;
MAD R8.xyz, R4, R6.w, R8;
MUL R8.xyz, R8, R10.w;
MOV R9, c[8];
MAD R5.xyz, R8, R9.x, R9.y;
MUL R5.xyz, R8, R5;
MAD R6.xyz, R8, R9.z, R9.w;
MAD R6.xyz, R8, R6, R12.y;
ADD R6.xyz, R6, R11.w;
RCP R7.x, R6.x;
RCP R7.y, R6.y;
RCP R7.z, R6.z;
MUL R8.xyz, R5, R7;
MAX R8.xyz, R8, R11.w;
MIN R8.xyz, R8, R11.y;
RSQ R7.x, R8.x;
RSQ R7.y, R8.y;
RSQ R7.z, R8.z;
MUL R8.xyz, R8, R7;
MOV R8.w, R11.y;
MOVR o[COLR], R8;
END
