// Windows only. The add-on is linked against "node.exe" for the functions of Node. Inside the desktop app those
// functions live in the program of the app itself, under another name. This hook answers the request for
// node.exe with the program that is running, so one build of the add-on loads in Node and in the app alike.
#ifdef _MSC_VER
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <delayimp.h>
#include <string.h>

static FARPROC WINAPI loadFromHost(unsigned int event, DelayLoadInfo* info) {
  if (event != dliNotePreLoadLibrary) return NULL;
  if (_stricmp(info->szDll, "node.exe") != 0) return NULL;
  return reinterpret_cast<FARPROC>(GetModuleHandle(NULL));
}

extern "C" const PfnDliHook __pfnDliNotifyHook2 = loadFromHost;
#endif
