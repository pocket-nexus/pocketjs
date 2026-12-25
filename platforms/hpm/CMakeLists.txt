# PocketJS platform integration for HPMicro HPM6880 (hpm_sdk + FreeRTOS).
#
# Include this file from an HPM SDK application CMakeLists.txt after
# `find_package(hpm-sdk REQUIRED ...)` and `project(...)`.
#
# Options:
#   POCKETJS_RUST_FROM_SOURCE (default ON): build programs/hpm/archive via Cargo
#   POCKETJS_RUST_ARCHIVE: prebuilt libpocket_hpm_runtime.a path (when OFF)
#   POCKETJS_FAST_RASTER (default OFF): build the archive with the software
#     rasterizer's POCKET_RASTER_FAST kernels
#   POCKETJS_QUICKJS_SOURCE: path to QuickJS-NG source dir (auto-resolved from
#     Cargo's locked rquickjs-sys crate when unset)
#   POCKETJS_HPM_HEAP_KB (default 16384): shared Rust + QuickJS TLSF heap in SDRAM
#   POCKETJS_HPM_GPU_TEX_POOL_KB (default 6144): non-cacheable GPU texture pool

get_filename_component(POCKETJS_HPM_DIR "${CMAKE_CURRENT_LIST_DIR}" ABSOLUTE)
get_filename_component(POCKETJS_REPO_ROOT "${POCKETJS_HPM_DIR}/../.." ABSOLUTE)

option(POCKETJS_RUST_FROM_SOURCE "Build libpocket_hpm_runtime.a from source via Cargo" ON)
set(POCKETJS_RUST_TARGET "riscv32imafc-unknown-none-elf" CACHE STRING "Rust target triple for HPM6880")
set(POCKETJS_RUST_ARCHIVE "" CACHE FILEPATH "Prebuilt libpocket_hpm_runtime.a (when POCKETJS_RUST_FROM_SOURCE=OFF)")
option(POCKETJS_FAST_RASTER "Build the archive with the POCKET_RASTER_FAST kernels" OFF)
set(POCKETJS_QUICKJS_SOURCE "" CACHE PATH "Path to QuickJS-NG source directory")
set(POCKETJS_HPM_HEAP_KB "16384" CACHE STRING "PocketJS shared TLSF heap in KB")
set(POCKETJS_HPM_GPU_TEX_POOL_KB "6144" CACHE STRING "Non-cacheable GPU texture staging pool in KB")

find_package(Python3 REQUIRED COMPONENTS Interpreter)

# ---- 1. Resolve QuickJS-NG 0.16.2 sources -----------------------------------
if(NOT POCKETJS_QUICKJS_SOURCE)
    execute_process(
        COMMAND "${Python3_EXECUTABLE}" "${POCKETJS_HPM_DIR}/tools/resolve_quickjs.py" "${POCKETJS_REPO_ROOT}"
        RESULT_VARIABLE qjs_res
        OUTPUT_VARIABLE qjs_dir
        ERROR_VARIABLE qjs_err
        OUTPUT_STRIP_TRAILING_WHITESPACE)
    if(NOT qjs_res EQUAL 0 OR NOT EXISTS "${qjs_dir}/quickjs.c")
        message(FATAL_ERROR
            "Could not resolve QuickJS-NG sources from Cargo metadata (${qjs_err}). "
            "Pass -DPOCKETJS_QUICKJS_SOURCE=<path> explicitly.")
    endif()
    set(POCKETJS_QUICKJS_SOURCE "${qjs_dir}")
endif()
message(STATUS "PocketJS QuickJS-NG source: ${POCKETJS_QUICKJS_SOURCE}")

# ---- 2. Build and prepare libpocket_hpm_runtime.a ---------------------------
set(POCKETJS_PREPARED_ARCHIVE "${CMAKE_CURRENT_BINARY_DIR}/pocketjs/libpocket_hpm_runtime.a")

if(POCKETJS_RUST_FROM_SOURCE)
    find_program(CARGO_EXECUTABLE cargo REQUIRED)
    set(POCKETJS_CARGO_MANIFEST "${POCKETJS_REPO_ROOT}/programs/hpm/archive/Cargo.toml")
    set(POCKETJS_CARGO_TARGET_DIR "${CMAKE_CURRENT_BINARY_DIR}/pocketjs/cargo-target")
    set(POCKETJS_RAW_ARCHIVE
        "${POCKETJS_CARGO_TARGET_DIR}/${POCKETJS_RUST_TARGET}/release/libpocket_hpm_runtime.a")
    set(POCKETJS_CARGO_FEATURES)
    if(POCKETJS_FAST_RASTER)
        list(APPEND POCKETJS_CARGO_FEATURES --features fast-raster)
    endif()

    add_custom_target(pocketjs_hpm_rust_archive ALL
        COMMAND "${CMAKE_COMMAND}" -E make_directory "${CMAKE_CURRENT_BINARY_DIR}/pocketjs"
        COMMAND "${CARGO_EXECUTABLE}" build --release --locked --no-default-features ${POCKETJS_CARGO_FEATURES}
            --target "${POCKETJS_RUST_TARGET}"
            --target-dir "${POCKETJS_CARGO_TARGET_DIR}"
            --manifest-path "${POCKETJS_CARGO_MANIFEST}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${POCKETJS_RAW_ARCHIVE}" "${POCKETJS_PREPARED_ARCHIVE}"
        COMMAND "${CMAKE_COMMAND}"
            -DPOCKETJS_ARCHIVE=${POCKETJS_PREPARED_ARCHIVE}
            -DPOCKETJS_ARCHIVER=${CMAKE_AR}
            -P "${POCKETJS_HPM_DIR}/prepare_archive.cmake"
        BYPRODUCTS "${POCKETJS_PREPARED_ARCHIVE}"
        WORKING_DIRECTORY "${POCKETJS_REPO_ROOT}"
        COMMENT "Building and preparing libpocket_hpm_runtime.a (${POCKETJS_RUST_TARGET})")
else()
    if(NOT EXISTS "${POCKETJS_RUST_ARCHIVE}")
        message(FATAL_ERROR
            "POCKETJS_RUST_FROM_SOURCE=OFF requires -DPOCKETJS_RUST_ARCHIVE=<path/to/libpocket_hpm_runtime.a>")
    endif()
    add_custom_target(pocketjs_hpm_rust_archive ALL
        COMMAND "${CMAKE_COMMAND}" -E make_directory "${CMAKE_CURRENT_BINARY_DIR}/pocketjs"
        COMMAND "${CMAKE_COMMAND}" -E copy "${POCKETJS_RUST_ARCHIVE}" "${POCKETJS_PREPARED_ARCHIVE}"
        COMMAND "${CMAKE_COMMAND}"
            -DPOCKETJS_ARCHIVE=${POCKETJS_PREPARED_ARCHIVE}
            -DPOCKETJS_ARCHIVER=${CMAKE_AR}
            -P "${POCKETJS_HPM_DIR}/prepare_archive.cmake"
        BYPRODUCTS "${POCKETJS_PREPARED_ARCHIVE}"
        COMMENT "Preparing prebuilt libpocket_hpm_runtime.a")
endif()

add_library(pocketjs_hpm_runtime STATIC IMPORTED GLOBAL)
set_target_properties(pocketjs_hpm_runtime PROPERTIES
    IMPORTED_LOCATION "${POCKETJS_PREPARED_ARCHIVE}")
add_dependencies(pocketjs_hpm_runtime pocketjs_hpm_rust_archive)

# ---- 3. QuickJS-NG static library (compiled with -fno-strict-aliasing) ------
add_library(pocketjs_quickjs STATIC
    "${POCKETJS_QUICKJS_SOURCE}/dtoa.c"
    "${POCKETJS_QUICKJS_SOURCE}/libregexp.c"
    "${POCKETJS_QUICKJS_SOURCE}/libunicode.c"
    "${POCKETJS_QUICKJS_SOURCE}/quickjs.c")
target_include_directories(pocketjs_quickjs PUBLIC "${POCKETJS_QUICKJS_SOURCE}")
target_compile_definitions(pocketjs_quickjs PRIVATE
    QUICKJS_NG_BUILD
    _GNU_SOURCE
    __DJGPP)
target_compile_options(pocketjs_quickjs PRIVATE
    -O2
    -fno-strict-aliasing
    -funsigned-char
    -Wno-undef
    -Wno-unused-parameter
    -Wno-sign-compare
    -Wno-implicit-fallthrough
    -Wno-missing-field-initializers
    -Wno-unused-but-set-variable
    -Wno-unused-function
    -Wno-maybe-uninitialized
    -Wno-array-bounds)
target_link_libraries(pocketjs_quickjs PRIVATE ${HPM_SDK_LIB_ITF} ${HPM_SDK_GCC_LIB_ITF})

# ---- 4. PocketJS HPM platform library (-Wall -Wextra -Werror) ---------------
set(POCKETJS_HPM_SOURCES
    "${POCKETJS_HPM_DIR}/hooks/hooks.c"
    "${POCKETJS_HPM_DIR}/hooks/package.c"
    "${POCKETJS_HPM_DIR}/gpu/device.c"
    "${POCKETJS_HPM_DIR}/gpu/pdma.c"
    "${POCKETJS_HPM_DIR}/gpu/vglite.c"
    "${POCKETJS_HPM_DIR}/gpu/selftest.c"
    "${POCKETJS_HPM_DIR}/display/display.c"
    "${POCKETJS_HPM_DIR}/input/keys.c"
    "${POCKETJS_HPM_DIR}/input/touch.c"
    "${POCKETJS_HPM_DIR}/guest/guest.c"
    "${POCKETJS_HPM_DIR}/runner/runner.c"
    "${POCKETJS_REPO_ROOT}/engine/guest-quickjs/src/guest.c")

add_library(pocketjs_hpm_platform STATIC ${POCKETJS_HPM_SOURCES})
target_include_directories(pocketjs_hpm_platform PUBLIC
    "${POCKETJS_HPM_DIR}/include"
    "${POCKETJS_REPO_ROOT}/contracts/generated"
    "${POCKETJS_REPO_ROOT}/gfx/hpm/render-gpu/include"
    "${POCKETJS_REPO_ROOT}/engine/guest-quickjs/include")
target_include_directories(pocketjs_hpm_platform PRIVATE
    "${POCKETJS_HPM_DIR}/gpu"
    "${POCKETJS_REPO_ROOT}/engine/guest-quickjs/src")
target_compile_definitions(pocketjs_hpm_platform PRIVATE
    POCKETJS_HPM_HEAP_KB=${POCKETJS_HPM_HEAP_KB}
    POCKETJS_HPM_GPU_TEX_POOL_KB=${POCKETJS_HPM_GPU_TEX_POOL_KB})
target_compile_options(pocketjs_hpm_platform PRIVATE -O2 -Wall -Wextra -Werror)
target_link_libraries(pocketjs_hpm_platform PUBLIC
    pocketjs_quickjs
    pocketjs_hpm_runtime
    ${HPM_SDK_LIB_ITF}
    ${HPM_SDK_GCC_LIB_ITF})

# Expose PocketJS headers to application sources and link into the HPM SDK `app` target.
sdk_app_inc(
    "${POCKETJS_HPM_DIR}/include"
    "${POCKETJS_REPO_ROOT}/contracts/generated"
    "${POCKETJS_REPO_ROOT}/gfx/hpm/render-gpu/include"
    "${POCKETJS_REPO_ROOT}/engine/guest-quickjs/include")
target_link_libraries(app PRIVATE
    pocketjs_hpm_platform
    pocketjs_hpm_runtime
    pocketjs_hpm_platform
    pocketjs_quickjs
    m)

# ---- 5. Helper to embed a user-compiled .pkb bundle into firmware -----------
function(pocketjs_hpm_embed)
    cmake_parse_arguments(EMBED "" "NAME;FILE" "" ${ARGN})
    if(NOT EMBED_NAME OR NOT EMBED_FILE)
        message(FATAL_ERROR "pocketjs_hpm_embed requires NAME and FILE")
    endif()
    get_filename_component(EMBED_FILE_ABS "${EMBED_FILE}" ABSOLUTE)
    if(NOT EXISTS "${EMBED_FILE_ABS}")
        message(FATAL_ERROR "PocketJS bundle file not found: ${EMBED_FILE_ABS}")
    endif()
    set(EMBED_OUT "${CMAKE_CURRENT_BINARY_DIR}/pocketjs/embed_${EMBED_NAME}.c")
    add_custom_command(
        OUTPUT "${EMBED_OUT}"
        COMMAND "${Python3_EXECUTABLE}" "${POCKETJS_HPM_DIR}/tools/embed_bundle.py"
            "${EMBED_NAME}" "${EMBED_FILE_ABS}" "${EMBED_OUT}"
        DEPENDS "${EMBED_FILE_ABS}" "${POCKETJS_HPM_DIR}/tools/embed_bundle.py"
        COMMENT "Embedding PocketJS bundle ${EMBED_FILE_ABS} as ${EMBED_NAME}")
    sdk_app_src("${EMBED_OUT}")
endfunction()
