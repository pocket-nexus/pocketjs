.section .rodata
.balign 64
.global city_start
city_start:
.incbin "city.bin"
.global city_end
city_end:
.balign 64
.global art_start
art_start:
.incbin "art.bin"
.balign 64
.global palettes
palettes:
.incbin "palettes.bin"
.balign 64
.global fonts_start
fonts_start:
.incbin "glyphs.bin"
.section .note.GNU-stack,"",@progbits
