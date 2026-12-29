"""Prints 1 when some process is using a microphone on this Mac, as a Zoom, Teams or FaceTime call does, else 0.

Reads each audio input device's kAudioDevicePropertyDeviceIsRunningSomewhere through CoreAudio. A call app that is only
open, or its audio driver, leaves every input idle. budget.sh reads it on a Mac the settings keep
quiet during calls.
"""
import ctypes
import ctypes.util


class Address(ctypes.Structure):
    _fields_ = [("selector", ctypes.c_uint32), ("scope", ctypes.c_uint32), ("element", ctypes.c_uint32)]


def code(s):
    return int.from_bytes(s.encode(), "big")


def values(ca, obj, selector, scope="glob"):
    addr = Address(code(selector), code(scope), 0)
    size = ctypes.c_uint32(0)
    if ca.AudioObjectGetPropertyDataSize(obj, ctypes.byref(addr), 0, None, ctypes.byref(size)):
        return []
    buf = (ctypes.c_uint32 * max(size.value // 4, 1))()
    if ca.AudioObjectGetPropertyData(obj, ctypes.byref(addr), 0, None, ctypes.byref(size), buf):
        return []
    return list(buf)[: size.value // 4]


def in_call():
    ca = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreAudio"))
    system = 1  # kAudioObjectSystemObject
    return any(values(ca, dev, "stm#", "inpt") and any(values(ca, dev, "gone")) for dev in values(ca, system, "dev#"))


if __name__ == "__main__":
    print(1 if in_call() else 0)
