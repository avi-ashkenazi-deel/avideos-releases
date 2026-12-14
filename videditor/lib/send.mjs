// Sending a file over HTTP without leaving it open.
// A <video> drops its request on every seek. pipe() alone keeps the file open when that happens, one more each
// time and for good, until the system refuses to start any program for this server (macOS says "spawn EBADF").
export function sendStream(res, stream) {
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
