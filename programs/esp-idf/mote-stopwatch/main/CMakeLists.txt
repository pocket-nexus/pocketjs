set(mote "$ENV{POCKET_MOTE_ROOT}/runtime")
set(adapter "${CMAKE_CURRENT_LIST_DIR}/../../../../platforms/mote")
idf_component_register(
    SRCS "main.c" "${adapter}/bridge.c"
         "${mote}/scene.c" "${mote}/actors.c" "${mote}/raster.c" "${mote}/asset.c"
    PRIV_INCLUDE_DIRS "${mote}" "${adapter}/include" "${POCKET_GENERATED}/profile"
    PRIV_REQUIRES m5_bsp_stopwatch pocket_runtime pocket_guest_quickjs
                  pocket_display_esp_lcd pocket_input_touch esp_timer esp_driver_usb_serial_jtag
    EMBED_FILES "${POCKET_GENERATED}/app.pkb")
target_compile_definitions(${COMPONENT_LIB} PRIVATE MOTE_LIBRARY MOTE_SIZE=256)
target_compile_options(${COMPONENT_LIB} PRIVATE -O3 -fno-math-errno -fno-trapping-math)
# Inline fminf/fmaxf in the hot raster and skinning loops on Xtensa. Keep
# IEEE checks in asset.c and the JS bridge that validate input floats.
set_source_files_properties("${mote}/scene.c" "${mote}/actors.c" "${mote}/raster.c"
    PROPERTIES COMPILE_OPTIONS "-ffinite-math-only;-fno-signed-zeros")
