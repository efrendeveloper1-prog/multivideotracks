import React, { useCallback } from 'react';
import { useAudioEngine } from '@/hooks/useAudioEngine';
import { extractMultitrackArchive, stripAudioExtension } from '@/utils/archiveExtractor';

export const StemUploader: React.FC = () => {
    const { addTrack } = useAudioEngine();

    const handleArchiveUpload = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;

        try {
            const { stemFiles } = await extractMultitrackArchive(file);

            if (stemFiles.length === 0) {
                alert('No se encontraron archivos de audio (.wav, .mp3, .m4a) en el comprimido.');
                event.target.value = '';
                return;
            }

            await Promise.all(
                stemFiles.map((audioFile) => {
                    const trackName = stripAudioExtension(audioFile.name) || 'Track';
                    return addTrack(audioFile, trackName);
                })
            );

            alert('Stems cargados correctamente!');
        } catch (error: any) {
            console.error('Error al procesar el archivo comprimido:', error);
            alert(error?.message || 'Error al leer el archivo comprimido.');
        }

        event.target.value = '';
    }, [addTrack]);

    return (
        <div className="p-4 border-2 border-dashed border-gray-300 rounded-lg">
            <h3 className="font-medium mb-2">📦 Subir Multitrack (ZIP / RAR)</h3>
            <input
                type="file"
                accept=".zip,.rar"
                onChange={handleArchiveUpload}
                className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
            />
            <p className="text-xs text-gray-500 mt-1">
                Sube un ZIP o RAR con tus archivos de audio (.mp3, .wav, .m4a). Se cargarán automáticamente.
            </p>
        </div>
    );
};
