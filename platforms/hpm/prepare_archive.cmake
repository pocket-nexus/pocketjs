if(NOT DEFINED POCKETJS_ARCHIVE OR NOT DEFINED POCKETJS_ARCHIVER)
    message(FATAL_ERROR
        "prepare_archive.cmake requires POCKETJS_ARCHIVE and POCKETJS_ARCHIVER")
endif()

# Rust's riscv32imafc-unknown-none-elf staticlib bundles compiler-rt C objects
# compiled for soft-float. HPM6880 firmware links with ilp32f and supplies those
# symbols from libgcc. Keep Rust's compiler_builtins and strip only the C
# compiler-rt group identified by its shared hash prefix.
execute_process(
    COMMAND "${POCKETJS_ARCHIVER}" t "${POCKETJS_ARCHIVE}"
    RESULT_VARIABLE list_result
    OUTPUT_VARIABLE archive_members
    ERROR_VARIABLE list_error
    OUTPUT_STRIP_TRAILING_WHITESPACE)
if(NOT list_result EQUAL 0)
    message(FATAL_ERROR
        "cannot inspect PocketJS HPM archive with ${POCKETJS_ARCHIVER}: ${list_error}")
endif()

string(REPLACE "\n" ";" archive_members "${archive_members}")
set(unresolved_members ${archive_members})
list(FILTER unresolved_members INCLUDE REGEX "^/[0-9]+$")
if(unresolved_members)
    message(FATAL_ERROR
        "${POCKETJS_ARCHIVER} does not resolve GNU archive long names; pass GNU ar or llvm-ar")
endif()

set(compiler_rt_prefix "")
foreach(member IN LISTS archive_members)
    if(member MATCHES "^([0-9a-f]+)-(int_util|popcountsi2)[.]o$")
        set(compiler_rt_prefix "${CMAKE_MATCH_1}")
        break()
    endif()
endforeach()
if(NOT compiler_rt_prefix)
    return()
endif()
list(FILTER archive_members INCLUDE REGEX "^${compiler_rt_prefix}-[A-Za-z0-9_]+[.]o$")

execute_process(
    COMMAND "${POCKETJS_ARCHIVER}" d "${POCKETJS_ARCHIVE}" ${archive_members}
    RESULT_VARIABLE delete_result
    ERROR_VARIABLE delete_error)
if(NOT delete_result EQUAL 0)
    message(FATAL_ERROR
        "cannot strip compiler-rt objects from PocketJS HPM archive: ${delete_error}")
endif()
list(LENGTH archive_members removed_count)
message(STATUS
    "PocketJS removed ${removed_count} soft-float compiler-rt objects from the HPM6880 archive")
