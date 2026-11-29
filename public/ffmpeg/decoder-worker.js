/* eslint-disable no-restricted-globals */
// Dedicated classic Web Worker for decoding audio formats (such as ALAC .m4a)
// that the browser's native AudioContext.decodeAudioData() cannot decode.
// Runs single-threaded @ffmpeg/core WASM locally from /public/ffmpeg/ (no SharedArrayBuffer needed).

let ffmpegPromise = null;

function getFFmpeg() {
    if (!ffmpegPromise) {
        ffmpegPromise = (async () => {
            importScripts('/ffmpeg/ffmpeg-core.js');
            const origin = self.location.origin;
            const coreURL = `${origin}/ffmpeg/ffmpeg-core.js`;
            const wasmURL = `${origin}/ffmpeg/ffmpeg-core.wasm`;
            const instance = await self.createFFmpegCore({
                mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL }))}`,
            });
            return instance;
        })().catch((err) => {
            ffmpegPromise = null;
            throw err;
        });
    }
    return ffmpegPromise;
}

self.onmessage = async (event) => {
    const { id, buffer, ext } = event.data;
    const safeExt = (ext || 'm4a').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'm4a';
    const inputPath = `in_${id}.${safeExt}`;
    const outputPath = `out_${id}.wav`;

    let ffmpeg = null;
    const logs = [];

    try {
        ffmpeg = await getFFmpeg();
        ffmpeg.setLogger(({ message }) => {
            if (message) {
                logs.push(message);
                if (logs.length > 30) logs.shift();
            }
        });

        ffmpeg.FS.writeFile(inputPath, new Uint8Array(buffer));

        const ret = ffmpeg.exec(
            '-i',
            inputPath,
            '-vn',
            '-acodec',
            'pcm_s16le',
            outputPath
        );
        ffmpeg.reset();

        if (ret !== 0) {
            throw new Error(`FFmpeg salió con código ${ret}: ${logs.slice(-5).join(' | ')}`);
        }

        const wavView = ffmpeg.FS.readFile(outputPath);
        // Copy out of WASM heap so we never detach Emscripten's shared memory buffer
        const wavCopy = new Uint8Array(wavView.byteLength);
        wavCopy.set(wavView);

        self.postMessage(
            { id, ok: true, buffer: wavCopy.buffer },
            [wavCopy.buffer]
        );
    } catch (error) {
        self.postMessage({
            id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
        });
    } finally {
        if (ffmpeg) {
            try {
                ffmpeg.FS.unlink(inputPath);
            } catch {}
            try {
                ffmpeg.FS.unlink(outputPath);
            } catch {}
        }
    }
};
