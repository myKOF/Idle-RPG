"""把 s5_deliver.py turn 步驟輸出的 PNG 序列合成 H.264 MP4（用 imageio-ffmpeg 附帶的 ffmpeg）。

用法：python tools/samurai3d/encode_turntable.py OUT_DIR [名稱]
"""
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg

out = Path(sys.argv[1])
name = sys.argv[2] if len(sys.argv) > 2 else 'WhiteSamurai'
frames = out / 'video' / 'frames'
dst = out / 'video' / (name + '_turntable_360.mp4')
subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-v', 'error', '-y', '-framerate', '30',
                '-i', str(frames / 'turn_%04d.png'), '-c:v', 'libx264', '-crf', '18',
                '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(dst)], check=True)
print('ENCODED', dst)
