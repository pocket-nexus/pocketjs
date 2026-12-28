!!FP2.0
# PlayStation 3 RSX Per-Pixel PBR + Tangent-Space Normal Map + MRAO + Emissive + Linear HDRI IBL.
#var float4 uCamPos  :  : c[0]  : -1 : 1
#var float4 uDirDir  :  : c[1]  : -1 : 1
#var float4 uDirCol  :  : c[2]  : -1 : 1
#var float4 uPt0Pos  :  : c[3]  : -1 : 1
#var float4 uPt0Col  :  : c[4]  : -1 : 1
#var float4 uPt1Pos  :  : c[5]  : -1 : 1
#var float4 uPt1Col  :  : c[6]  : -1 : 1
#var float4 uPt2Pos  :  : c[7]  : -1 : 1
#var float4 uPt2Col  :  : c[8]  : -1 : 1
#var float4 uHemiSky :  : c[9]  : -1 : 1
#var float4 uHemiGnd :  : c[10] : -1 : 1
#var float4 uFogCol  :  : c[11] : -1 : 1
#var float4 uK0      :  : c[12] : -1 : 1
#var float4 uK1      :  : c[13] : -1 : 1
#var float4 uK2      :  : c[14] : -1 : 1
#var float4 uK3      :  : c[15] : -1 : 1
#var float4 uK4      :  : c[16] : -1 : 1
#var sampler2D uAlbedo   :  : texunit 0 : -1 : 1
#var sampler2D uEnvMap   :  : texunit 1 : -1 : 1
#var sampler2D uMRAO     :  : texunit 2 : -1 : 1
#var sampler2D uEmissive :  : texunit 3 : -1 : 1
#var sampler2D uNormal   :  : texunit 4 : -1 : 1
MOV R11, c[12];
MOV R8, c[13];
TEX R0, f[TEX0], texture[0], 2D;
MUL R0.xyz, R0, R0;
MUL R0, R0, f[COL0];
DP3 R1.w, f[TEX2], f[TEX2];
MAX R1.w, R1.w, R11.w;
RSQ R1.w, R1.w;
MUL R1.xyz, f[TEX2], R1.w;
TEX R5, f[TEX0], texture[4], 2D;
MAD R5.xyz, R5, R8.y, -R11.y;
MOV R6, f[TEX5];
MOV R7, f[TEX6];
MUL R6.xyz, R6, R5.x;
MAD R6.xyz, R7, R5.y, R6;
MAD R1.xyz, R1, R5.z, R6;
DP3 R1.w, R1, R1;
MAX R1.w, R1.w, R11.w;
RSQ R1.w, R1.w;
MUL R1.xyz, R1, R1.w;
MOV R10, c[0];
MOV R9, f[TEX1];
ADD R2.xyz, R10, -R9;
DP3 R2.w, R2, R2;
MAX R3.w, R2.w, R11.w;
RSQ R3.w, R3.w;
MUL R2.xyz, R2, R3.w;
TEX R5, f[TEX0], texture[2], 2D;
MUL R3.x, f[TEX4].x, R5.y;
MAX R3.x, R3.x, R8.x;
MIN R3.x, R3.x, R11.y;
MUL R3.y, f[TEX4].y, R5.z;
MOV R3.z, f[TEX4].z;
ADD R3.w, R11.y, -R3.x;
MUL R4.z, R3.x, R3.x;
RCP R4.z, R4.z;
MAD R4.x, R4.z, R8.y, R8.z;
MOV R7, c[14];
MAX R4.x, R4.x, R7.x;
MIN R4.x, R4.x, R8.w;
ADD R4.y, R4.x, R7.y;
MUL R4.y, R4.y, R7.z;
DP3 R4.z, R1, R2;
MAX R4.z, R4.z, R11.w;
MIN R4.z, R4.z, R11.y;
ADD R4.w, R11.y, -R4.z;
MUL R5.w, R4.w, R4.w;
MUL R5.w, R5.w, R5.w;
MUL R4.w, R5.w, R4.w;
MOV R6.w, R5.x;
LRP R5.xyz, R3.y, R0, R7.w;
LRP R6.xyz, R4.w, R11.y, R5;
MAX R10.xyz, R3.w, R5;
LRP R10.xyz, R4.w, R10, R5;
ADD R5.w, R11.y, -R3.y;
MUL R7.xyz, R0, R5.w;
MAD R8.w, R1.y, R11.z, R11.z;
MOV R8, c[9];
MOV R12, c[10];
LRP R12.xyz, R8.w, R8, R12;
MUL R8.xyz, R7, R12;
MUL R8.xyz, R8, R6.w;
ADD R5.w, R4.z, R4.z;
MAD R5.xyz, R1, R5.w, -R2;
MOV R4.z, |R5.x|;
MOV R4.w, |R5.z|;
ADD R5.w, R4.z, R4.w;
ADD R5.w, R5.w, R11.w;
RCP R5.w, R5.w;
MUL R4.z, R5.x, R5.w;
MOV R9, c[15];
MOV R12.w, R9.w;
MAD R4.w, R4.z, R9.x, R9.x;
MAD R5.x, R4.z, -R9.x, R9.y;
SLT R5.w, R5.z, R11.x;
LRP R5.x, R5.w, R5.x, R4.w;
MAD R5.y, R5.y, R9.z, R11.z;
TEX R5, R5, texture[1], 2D;
MUL R5.xyz, R5, R5;
MUL R5.xyz, R5, R3.z;
LRP R5.xyz, R3.x, R12, R5;
MUL R5.xyz, R5, R10;
MAD R8.xyz, R5, R6.w, R8;
MOV R9, c[1];
DP3 R4.z, R1, R9;
MAX R4.z, R4.z, R11.x;
ADD R5.xyz, R9, R2;
DP3 R5.w, R5, R5;
MAX R5.w, R5.w, R11.w;
RSQ R5.w, R5.w;
MUL R5.xyz, R5, R5.w;
DP3 R4.w, R1, R5;
MAX R4.w, R4.w, R11.w;
POW R5.w, R4.w, R4.x;
MUL R5.w, R5.w, R4.y;
MUL R5.w, R5.w, R4.z;
MUL R5.xyz, R7, R4.z;
MAD R5.xyz, R6, R5.w, R5;
MOV R9, c[2];
MAD R8.xyz, R5, R9, R8;
MOV R4.x, R3.w;
MUL R4.x, R4.x, R4.x;
ADD R4.y, R4.x, R11.z;
MOV R9, c[3];
ADD R5.xyz, R9, -f[TEX1];
DP3 R5.w, R5, R5;
MAX R4.z, R5.w, R11.w;
RSQ R4.z, R4.z;
MUL R5.xyz, R5, R4.z;
MAD R4.z, R5.w, R9.w, R11.y;
RCP R4.z, R4.z;
DP3 R4.w, R1, R5;
MAX R4.w, R4.w, R11.x;
ADD R9.xyz, R5, R2;
DP3 R9.w, R9, R9;
RSQ R9.w, R9.w;
MUL R9.xyz, R9, R9.w;
DP3 R5.w, R1, R9;
MAX R5.w, R5.w, R11.x;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R4.y;
MUL R5.xyz, R7, R4.w;
MAD R5.xyz, R6, R5.w, R5;
MUL R5.xyz, R5, R4.z;
MOV R9, c[4];
MAD R8.xyz, R5, R9, R8;
MOV R9, c[5];
ADD R5.xyz, R9, -f[TEX1];
DP3 R5.w, R5, R5;
MAX R4.z, R5.w, R11.w;
RSQ R4.z, R4.z;
MUL R5.xyz, R5, R4.z;
MAD R4.z, R5.w, R9.w, R11.y;
RCP R4.z, R4.z;
DP3 R4.w, R1, R5;
MAX R4.w, R4.w, R11.x;
ADD R9.xyz, R5, R2;
DP3 R9.w, R9, R9;
RSQ R9.w, R9.w;
MUL R9.xyz, R9, R9.w;
DP3 R5.w, R1, R9;
MAX R5.w, R5.w, R11.x;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R4.y;
MUL R5.xyz, R7, R4.w;
MAD R5.xyz, R6, R5.w, R5;
MUL R5.xyz, R5, R4.z;
MOV R9, c[6];
MAD R8.xyz, R5, R9, R8;
MOV R9, c[7];
ADD R5.xyz, R9, -f[TEX1];
DP3 R5.w, R5, R5;
MAX R4.z, R5.w, R11.w;
RSQ R4.z, R4.z;
MUL R5.xyz, R5, R4.z;
MAD R4.z, R5.w, R9.w, R11.y;
RCP R4.z, R4.z;
DP3 R4.w, R1, R5;
MAX R4.w, R4.w, R11.x;
ADD R9.xyz, R5, R2;
DP3 R9.w, R9, R9;
RSQ R9.w, R9.w;
MUL R9.xyz, R9, R9.w;
DP3 R5.w, R1, R9;
MAX R5.w, R5.w, R11.x;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R5.w;
MUL R5.w, R5.w, R4.y;
MUL R5.xyz, R7, R4.w;
MAD R5.xyz, R6, R5.w, R5;
MUL R5.xyz, R5, R4.z;
MOV R9, c[8];
MAD R8.xyz, R5, R9, R8;
TEX R5, f[TEX0], texture[3], 2D;
MUL R5.xyz, R5, R5;
MAD R8.xyz, f[TEX3], R5, R8;
MUL R8.xyz, R8, R10.w;
MOV R9, c[16];
MAD R5.xyz, R8, R9.x, R9.y;
MUL R5.xyz, R8, R5;
MAD R6.xyz, R8, R9.z, R9.w;
MAD R6.xyz, R8, R6, R12.w;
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
ADD R5.xyz, R0, f[TEX3];
SGE R5.w, f[TEX3].w, R11.z;
LRP R8.xyz, R5.w, R5, R8;
MAD R6.xyz, R1, R11.z, R11.z;
SGE R6.w, f[TEX4].w, R11.z;
LRP R8.xyz, R6.w, R6, R8;
MOV R9, c[11];
MUL R7.x, R2.w, R9.w;
MUL R7.x, R7.x, -R11.y;
EX2 R7.y, R7.x;
MAX R7.y, R7.y, R11.x;
MIN R7.y, R7.y, R11.y;
LRP R8.xyz, R7.y, R8, R9;
MOV R8.w, R0.w;
MOVR o[COLR], R8;
END
