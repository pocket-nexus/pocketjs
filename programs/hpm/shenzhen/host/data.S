.section .rodata
.balign 64
.global city_start
city_start:
.incbin "city.bin"
.global city_end
city_end:
#ifndef ROUTE_ONLY
.balign 64
.global art_start
art_start:
.incbin "art.bin"
.global art_end
art_end:
#endif
.section .note.GNU-stack,"",@progbits
