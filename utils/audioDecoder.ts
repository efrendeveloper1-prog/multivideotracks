let decoderWorker: Worker | null = null;
let nextRequestId = 1;
let workerQueue: Promise<unknown> = Promise.resolve();

function getDecoderWorker(): Worker {
    if (!decoderWorker) {
        decoderWorker = new Worker('/ffmpeg/decoder-worker.js');
    }
    return decoderWorker;
}

function transcodeToWavWithFFmpeg(rawBuffer: ArrayBuffer, ext: string): Promise<ArrayBuffer> {
    // Serialize calls through a queue so the single FFmpeg WASM instance never runs two exec()s concurrently
    const run = async (): Promise<ArrayBuffer> => {
        const worker = getDecoderWorker();
        const id = nextRequestId++;

        return new Promise<ArrayBuffer>((resolve, reject) => {
            const handleMessage = (event: MessageEvent) => {
                if (event.data?.id !== id) return;
                cleanup();
                if (event.data.ok) {
                    resolve(event.data.buffer as ArrayBuffer);
                } else {
                    reject(new Error(event.data.error || 'Error al decodificar audio con FFmpeg.'));
                }
            };

            const handleError = (err: ErrorEvent) => {
                cleanup();
                // Reset worker on fatal crash so future calls can recover
                try {
                    decoderWorker?.terminate();
                } catch {}
                decoderWorker = null;
                reject(new Error(err.message || 'Error en el worker de decodificación de audio.'));
            };

            const cleanup = () => {
                worker.removeEventListener('message', handleMessage);
                worker.removeEventListener('error', handleError);
            };

            worker.addEventListener('message', handleMessage);
            worker.addEventListener('error', handleError);

            worker.postMessage({ id, buffer: rawBuffer, ext }, [rawBuffer]);
        });
    };

    const resultPromise = workerQueue.then(run, run);
    workerQueue = resultPromise.catch(() => {});
    return resultPromise;
}

/**
 * Decodes an audio File into an AudioBuffer.
 * Tries the browser's native AudioContext.decodeAudioData() first (fastest for WAV, MP3, AAC M4A).
 * If native decoding fails (e.g., ALAC / Apple Lossless inside .m4a on Chrome/Edge/Firefox),
 * automatically falls back to local FFmpeg WebAssembly to transcode to PCM WAV and decodes that.
 */
export async function decodeAudioFile(
    audioContext: AudioContext,
    file: File
): Promise<AudioBuffer> {
    const rawBuffer = await file.arrayBuffer();

    try {
        // Slice so rawBuffer stays intact if native decodeAudioData detaches and fails
        return await audioContext.decodeAudioData(rawBuffer.slice(0));
    } catch (nativeError) {
        console.warn(
            `[audioDecoder] Native decodeAudioData failed for "${file.name}", falling back to FFmpeg WASM...`,
            nativeError
        );

        const ext = file.name.split('.').pop()?.toLowerCase() || 'm4a';
        const wavBuffer = await transcodeToWavWithFFmpeg(rawBuffer, ext);
        return await audioContext.decodeAudioData(wavBuffer);
    }
}
