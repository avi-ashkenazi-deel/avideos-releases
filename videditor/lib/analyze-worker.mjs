// Runs media analysis (ffmpeg scene detection, keyframes, contact sheets, tempo) on a worker thread.
// analyzeFile is synchronous and can take seconds per clip; on the main thread it froze the whole server.
import { parentPort } from 'node:worker_threads';
import { analyzeFile } from './analyze.mjs';
import { analyzeReference } from './reference.mjs';

// { entry, outDir }: one media file of a project. { reference, outDir }: a video to remake, shot by shot.
parentPort.on('message', ({ id, entry, outDir, reference }) => {
  const onLog = (text) => parentPort.postMessage({ id, log: text });
  try {
    const rec = reference ? analyzeReference(reference, outDir, { onLog }) : analyzeFile(entry, outDir, { onLog });
    parentPort.postMessage({ id, rec });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
