# The native geometry kernel of Mill: OpenCASCADE behind a Node add-on (N-API, so one build serves every
# Node and Electron version). Portable C++17; the same file builds on macOS, Linux and Windows.
#   cmake -S native -B native/build -DCMAKE_BUILD_TYPE=Release && cmake --build native/build -j
cmake_minimum_required(VERSION 3.20)
project(millkernel CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

find_package(OpenCASCADE REQUIRED)

# Node headers: next to the node binary unless NODE_INCLUDE_DIR says otherwise.
if(NOT NODE_INCLUDE_DIR)
  execute_process(COMMAND node -p "require('path').resolve(process.execPath, '..', '..', 'include', 'node')" OUTPUT_VARIABLE NODE_INCLUDE_DIR OUTPUT_STRIP_TRAILING_WHITESPACE)
endif()

file(GLOB KERNEL_SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/src/*.cpp)
add_library(millkernel SHARED ${KERNEL_SOURCES})
set_target_properties(millkernel PROPERTIES PREFIX "" SUFFIX ".node")
target_include_directories(millkernel PRIVATE ${NODE_INCLUDE_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/third_party/node-addon-api ${OpenCASCADE_INCLUDE_DIR})
target_compile_definitions(millkernel PRIVATE NAPI_VERSION=8 NAPI_CPP_EXCEPTIONS NODE_ADDON_API_DISABLE_DEPRECATED)
target_link_directories(millkernel PRIVATE ${OpenCASCADE_LIBRARY_DIR})
target_link_libraries(millkernel PRIVATE
  TKernel TKMath TKG2d TKG3d TKGeomBase TKBRep TKGeomAlgo TKTopAlgo TKPrim TKBO TKBool TKFillet TKOffset
  TKShHealing TKMesh TKHLR TKXSBase TKDESTEP TKDEIGES TKDE TKCDF TKLCAF TKXCAF TKCAF)
if(APPLE)
  # The symbols of Node itself are found when the add-on is loaded.
  target_link_options(millkernel PRIVATE -undefined dynamic_lookup)
endif()
if(MSVC)
  target_compile_options(millkernel PRIVATE /EHsc /bigobj /utf-8)
  target_compile_definitions(millkernel PRIVATE _USE_MATH_DEFINES NOMINMAX _CRT_SECURE_NO_WARNINGS)
  # The functions of Node come from node.lib (given as NODE_LIB) and are found when the add-on is loaded: in Node
  # from node.exe, in the desktop app from the program of the app (win_delay_load_hook.cpp).
  if(NOT NODE_LIB)
    message(FATAL_ERROR "On Windows give -DNODE_LIB=<path to node.lib> (from nodejs.org/dist/<version>/win-x64/node.lib)")
  endif()
  target_link_libraries(millkernel PRIVATE ${NODE_LIB} delayimp)
  target_link_options(millkernel PRIVATE /DELAYLOAD:node.exe)
else()
  target_compile_options(millkernel PRIVATE -fexceptions -Wall -Wno-deprecated-declarations)
endif()
