idf_component_register(
    SRCS "src/lanes.c"
    INCLUDE_DIRS "include"
    REQUIRES pocket_runtime
    PRIV_REQUIRES freertos heap
    REQUIRED_IDF_TARGETS esp32s3 esp32p4
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Wextra -Werror)
