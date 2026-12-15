// Sending a file over HTTP without leaving it open.
// A <video> drops its request on every seek. pipe() alone keeps the file open when that happens, one more each
// time and for good, until the system refuses to start any program for this server (macOS says "spawn EBADF").
export function sendStream(res, stream) {
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

// Footage goes to the browser a part at a time.
// A <video> asks for a file "from byte N to the end", and stops reading when it has a few seconds in hand. Answered
// to the end of the file, such a request can stay open for as long as the page lives (seen in Chromium when several
// videos on the page play the same file: one request for each such file). A browser opens six connections to one
// server at most. With six such files in the preview, every other request (an edit, the next load of the preview, a
// clip that still needs its footage) waited for a connection that never came free.
// An answer that ends after PART bytes is taken in whole, so its connection is free again, and the browser asks for
// the next part when it needs it (Content-Range says where the answer stops and how long the file is).
// Measured in Chromium, December 2026: an answer of up to 2.5 MB is taken in whole even when the video is not reading,
// and one of 3 MB or more can stay open. Each part costs about 30 ms, so 1 MB is up to 35 MB of footage a second.
export const PART = 1024 * 1024;

/**
 * The bytes a Range header asks for, of a file of `size` bytes: { start, end } (both counted),
 * null when the whole file is asked for (no header, or one this server does not read),
 * false when the range lies outside the file (the answer is 416).
 * part: the most bytes that "bytes=N-" is answered with; 0 answers it to the end of the file.
 */
export function byteRange(header, size, part = 0) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || ''); if (!m || !(size > 0)) return null;
  let start = m[1] ? Number(m[1]) : 0; let end = m[2] ? Number(m[2]) : size - 1;
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1; } // "bytes=-N": the last N bytes
  else if (part > 0 && !m[2]) end = Math.min(end, start + part - 1);
  return start >= size || end >= size || start > end ? false : { start, end };
}
