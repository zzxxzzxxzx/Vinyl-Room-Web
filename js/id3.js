// ==========================================
// PURE-JS ID3v2.3 / v2.4 METADATA & COVER ART PARSER
// ==========================================

function readSyncsafeInt(bytes, offset) {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  );
}

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) >>> 0) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  );
}

function decodeTextFrame(data) {
  if (!data || data.length === 0) return '';
  const encoding = data[0];
  const body = data.subarray(1);
  let text = '';
  try {
    if (encoding === 0) {
      text = new TextDecoder('iso-8859-1').decode(body);
    } else if (encoding === 1) {
      text = new TextDecoder('utf-16').decode(body);
    } else if (encoding === 2) {
      text = new TextDecoder('utf-16be').decode(body);
    } else {
      text = new TextDecoder('utf-8').decode(body);
    }
  } catch (_) {
    try {
      text = new TextDecoder('utf-8').decode(body);
    } catch (__) {
      text = '';
    }
  }
  return text.replace(/\0+/g, ' ').trim();
}

function findTerminator(bytes, start, isWide) {
  if (isWide) {
    for (let i = start; i + 1 < bytes.length; i += 2) {
      if (bytes[i] === 0 && bytes[i + 1] === 0) return i;
    }
    return -1;
  }
  for (let i = start; i < bytes.length; i++) {
    if (bytes[i] === 0) return i;
  }
  return -1;
}

function parseApicFrame(data) {
  if (!data || data.length < 4) return null;
  const encoding = data[0];
  const mimeEnd = findTerminator(data, 1, false);
  if (mimeEnd === -1) return null;
  const mimeBytes = data.subarray(1, mimeEnd);
  let mime = 'image/jpeg';
  try {
    mime = new TextDecoder('iso-8859-1').decode(mimeBytes).trim() || 'image/jpeg';
  } catch (_) {}
  if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mime)) {
    mime = 'image/jpeg';
  }
  const descStart = mimeEnd + 2; // skip null + picture type byte
  if (descStart >= data.length) return null;
  const isWide = encoding === 1 || encoding === 2;
  const descEnd = findTerminator(data, descStart, isWide);
  const imgStart = descEnd === -1 ? descStart : (descEnd + (isWide ? 2 : 1));
  if (imgStart >= data.length) return null;
  const imgBytes = data.subarray(imgStart);
  if (imgBytes.length < 64) return null;
  return new Blob([imgBytes], { type: mime });
}

function resizeCoverBlobToDataUrl(blob, maxSize = 256) {
  return new Promise((resolve) => {
    const objUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || maxSize;
        const h = img.naturalHeight || maxSize;
        const side = Math.min(w, h);
        const sx = (w - side) / 2;
        const sy = (h - side) / 2;
        const target = Math.min(maxSize, side);
        const canvas = document.createElement('canvas');
        canvas.width = target;
        canvas.height = target;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, side, side, 0, 0, target, target);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        URL.revokeObjectURL(objUrl);
        resolve(dataUrl);
      } catch (_) {
        URL.revokeObjectURL(objUrl);
        resolve('');
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve('');
    };
    img.src = objUrl;
  });
}

export async function parseAudioMetadata(file) {
  const result = {
    title: '',
    artist: '',
    album: '',
    coverDataUrl: ''
  };
  if (!file || typeof file.slice !== 'function') return result;

  try {
    const headBuf = await file.slice(0, 10).arrayBuffer();
    if (headBuf.byteLength < 10) return result;
    const header = new Uint8Array(headBuf);
    // Check for 'ID3' magic header
    if (header[0] !== 0x49 || header[1] !== 0x44 || header[2] !== 0x33) {
      return result;
    }
    const version = header[3];
    if (version !== 3 && version !== 4) {
      return result;
    }
    const flags = header[5];
    const tagSize = readSyncsafeInt(header, 6);
    const readLen = Math.min(tagSize + 10, 2 * 1024 * 1024, file.size);
    const fullBuf = await file.slice(0, readLen).arrayBuffer();
    const bytes = new Uint8Array(fullBuf);

    let offset = 10;
    // Skip extended header if flag bit 6 is set
    if ((flags & 0x40) !== 0 && offset + 4 <= bytes.length) {
      const extSize = version === 4 ? readSyncsafeInt(bytes, offset) : readUint32BE(bytes, offset);
      offset += version === 4 ? extSize : (extSize + 4);
    }

    const end = Math.min(bytes.length, tagSize + 10);
    let coverBlob = null;

    while (offset + 10 <= end) {
      const frameIdBytes = bytes.subarray(offset, offset + 4);
      if (frameIdBytes[0] === 0) break; // padding
      const frameId = String.fromCharCode(frameIdBytes[0], frameIdBytes[1], frameIdBytes[2], frameIdBytes[3]);
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;

      const frameSize = version === 4
        ? readSyncsafeInt(bytes, offset + 4)
        : readUint32BE(bytes, offset + 4);

      if (frameSize <= 0 || offset + 10 + frameSize > bytes.length) break;
      const frameData = bytes.subarray(offset + 10, offset + 10 + frameSize);

      if (frameId === 'TIT2' && !result.title) {
        result.title = decodeTextFrame(frameData);
      } else if (frameId === 'TPE1' && !result.artist) {
        result.artist = decodeTextFrame(frameData);
      } else if (frameId === 'TALB' && !result.album) {
        result.album = decodeTextFrame(frameData);
      } else if (frameId === 'APIC' && !coverBlob) {
        coverBlob = parseApicFrame(frameData);
      }

      offset += 10 + frameSize;
    }

    if (coverBlob) {
      result.coverDataUrl = await resizeCoverBlobToDataUrl(coverBlob, 256);
    }
  } catch (_) {
    // Gracefully fall back to filename metadata
  }

  return result;
}
