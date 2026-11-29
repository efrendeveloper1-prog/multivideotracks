import JSZip from 'jszip';

export const ARCHIVE_EXTENSIONS_REGEX = /\.(zip|rar)$/i;
export const AUDIO_EXTENSIONS_REGEX = /\.(wav|mp3|m4a)$/i;
export const VIDEO_EXTENSIONS_REGEX = /\.(mp4|mov|webm|avi)$/i;

export interface ExtractedArchiveResult {
    stemFiles: File[];
    videoFile?: File;
}

let wasmBinaryPromise: Promise<ArrayBuffer> | null = null;

function getBaseName(path: string): string {
    return path.split(/[/\\]/).pop() || path;
}

function isIgnoredMetadataPath(path: string): boolean {
    const normalized = path.replace(/\\/g, '/');
    const baseName = getBaseName(normalized);
    return (
        normalized.startsWith('__MACOSX/') ||
        normalized.includes('/__MACOSX/') ||
        baseName.startsWith('._') ||
        baseName === '.DS_Store'
    );
}

export function isArchiveFile(filename: string): boolean {
    return ARCHIVE_EXTENSIONS_REGEX.test(filename);
}

export function isRarFile(filename: string): boolean {
    return /\.rar$/i.test(filename);
}

export function isAudioFile(filename: string): boolean {
    return AUDIO_EXTENSIONS_REGEX.test(filename);
}

export function isVideoFile(filename: string): boolean {
    return VIDEO_EXTENSIONS_REGEX.test(filename);
}

export function stripArchiveExtension(filename: string): string {
    return filename.replace(ARCHIVE_EXTENSIONS_REGEX, '');
}

export function stripAudioExtension(filename: string): string {
    return filename.replace(AUDIO_EXTENSIONS_REGEX, '');
}

export function getAudioMimeType(filename: string): string {
    const ext = filename.split('.').pop()?.toLowerCase();
    switch (ext) {
        case 'wav':
            return 'audio/wav';
        case 'm4a':
            return 'audio/mp4';
        case 'mp3':
        default:
            return 'audio/mpeg';
    }
}

export function getVideoMimeType(filename: string): string {
    const ext = filename.split('.').pop()?.toLowerCase();
    switch (ext) {
        case 'mov':
            return 'video/quicktime';
        case 'webm':
            return 'video/webm';
        case 'avi':
            return 'video/x-msvideo';
        case 'mp4':
        default:
            return 'video/mp4';
    }
}

async function loadUnrarWasmBinary(): Promise<ArrayBuffer> {
    if (!wasmBinaryPromise) {
        wasmBinaryPromise = fetch('/unrar.wasm').then(async (res) => {
            if (!res.ok) {
                wasmBinaryPromise = null;
                throw new Error('No se pudo cargar el módulo WebAssembly para descomprimir RAR (/unrar.wasm).');
            }
            return res.arrayBuffer();
        });
    }
    return wasmBinaryPromise;
}

async function detectArchiveType(file: File): Promise<'zip' | 'rar'> {
    // Sniff magic bytes first to support misnamed archives reliably
    try {
        const headerBytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
        // RAR4 ("Rar!\x1A\x07\x00") and RAR5 ("Rar!\x1A\x07\x01\x00") both start with "Rar!"
        if (
            headerBytes.length >= 4 &&
            headerBytes[0] === 0x52 &&
            headerBytes[1] === 0x61 &&
            headerBytes[2] === 0x72 &&
            headerBytes[3] === 0x21
        ) {
            return 'rar';
        }
        // ZIP signature "PK\x03\x04", "PK\x05\x06", or "PK\x07\x08"
        if (headerBytes.length >= 2 && headerBytes[0] === 0x50 && headerBytes[1] === 0x4b) {
            return 'zip';
        }
    } catch {
        // Fallback to filename extension check
    }

    return isRarFile(file.name) ? 'rar' : 'zip';
}

async function extractZipArchive(
    file: File,
    onProgress?: (progress: number) => void
): Promise<ExtractedArchiveResult> {
    const zip = new JSZip();
    const contents = await zip.loadAsync(file);

    const stemFiles: File[] = [];
    let videoFile: File | undefined;

    const entriesToExtract = Object.keys(contents.files).filter((relativePath) => {
        const fileEntry = contents.files[relativePath];
        if (fileEntry.dir || isIgnoredMetadataPath(relativePath)) return false;
        return isAudioFile(relativePath) || isVideoFile(relativePath);
    });

    const totalFiles = entriesToExtract.length;
    let completedCount = 0;

    const notifyProgress = () => {
        completedCount++;
        if (onProgress) {
            const pct = totalFiles > 0 ? Math.round((completedCount / totalFiles) * 100) : 100;
            onProgress(pct);
        }
    };

    const promises: Promise<void>[] = [];

    for (const relativePath of entriesToExtract) {
        const fileEntry = contents.files[relativePath];
        const baseName = getBaseName(relativePath);

        if (isAudioFile(relativePath)) {
            promises.push(
                fileEntry.async('blob').then((blob) => {
                    stemFiles.push(
                        new File([blob], baseName || 'track', {
                            type: blob.type || getAudioMimeType(baseName),
                        })
                    );
                    notifyProgress();
                })
            );
        } else if (isVideoFile(relativePath)) {
            promises.push(
                fileEntry.async('blob').then((blob) => {
                    videoFile = new File([blob], baseName || 'video', {
                        type: blob.type || getVideoMimeType(baseName),
                    });
                    notifyProgress();
                })
            );
        }
    }

    await Promise.all(promises);
    if (totalFiles === 0 && onProgress) onProgress(100);

    return { stemFiles, videoFile };
}

async function extractRarArchive(
    file: File,
    onProgress?: (progress: number) => void
): Promise<ExtractedArchiveResult> {
    const [{ createExtractorFromData }, wasmBinary, arrayBuffer] = await Promise.all([
        import('node-unrar-js'),
        loadUnrarWasmBinary(),
        file.arrayBuffer(),
    ]);

    const extractor = await createExtractorFromData({
        wasmBinary,
        data: arrayBuffer,
    });

    // First pass: inspect headers to know how many media files we'll extract
    const list = extractor.getFileList();
    const allHeaders = Array.from(list.fileHeaders);

    const targetNames = allHeaders
        .filter((header) => {
            if (header.flags.directory || isIgnoredMetadataPath(header.name)) return false;
            return isAudioFile(header.name) || isVideoFile(header.name);
        })
        .map((header) => header.name);

    const totalFiles = targetNames.length;
    if (totalFiles === 0) {
        if (onProgress) onProgress(100);
        return { stemFiles: [], videoFile: undefined };
    }

    const stemFiles: File[] = [];
    let videoFile: File | undefined;
    let completedCount = 0;

    const extracted = extractor.extract({ files: targetNames });

    while (true) {
        const next = extracted.files.next();
        if (next.done) break;
        const item = next.value;
        if (item.fileHeader.flags.directory || !item.extraction) continue;

        const baseName = getBaseName(item.fileHeader.name);
        const bytes = new Uint8Array(item.extraction);

        if (isAudioFile(item.fileHeader.name)) {
            stemFiles.push(
                new File([bytes], baseName || 'track', {
                    type: getAudioMimeType(baseName),
                })
            );
        } else if (isVideoFile(item.fileHeader.name)) {
            videoFile = new File([bytes], baseName || 'video', {
                type: getVideoMimeType(baseName),
            });
        }

        completedCount++;
        if (onProgress) {
            onProgress(Math.round((completedCount / totalFiles) * 100));
        }
    }

    return { stemFiles, videoFile };
}

export async function extractMultitrackArchive(
    file: File,
    onProgress?: (progress: number) => void
): Promise<ExtractedArchiveResult> {
    const type = await detectArchiveType(file);
    try {
        if (type === 'rar') {
            return await extractRarArchive(file, onProgress);
        }
        return await extractZipArchive(file, onProgress);
    } catch (error: any) {
        if (error?.reason === 'ERAR_MISSING_PASSWORD' || error?.reason === 'ERAR_BAD_PASSWORD') {
            throw new Error('El archivo RAR está protegido con contraseña.');
        }
        throw error;
    }
}
