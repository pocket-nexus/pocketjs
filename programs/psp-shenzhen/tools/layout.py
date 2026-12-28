"""The PSP GE fetches swizzled textures as 16-byte by eight-row blocks."""
import numpy as np


def swizzle(data, height):
    source = np.frombuffer(data, dtype=np.uint8)
    assert height % 8 == 0 and len(source) % (16 * height) == 0
    return source.reshape(height // 8, 8, -1, 16).transpose(0, 2, 1, 3).tobytes()
