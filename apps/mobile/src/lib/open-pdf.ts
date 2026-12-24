/** Downloading a PDF from the API and opening it on the phone (the monthly statement, payslips). */
import { Platform, Share } from 'react-native';
import { File, Paths } from 'expo-file-system';
import { apiFile } from './api/client';
import { Dialog } from './dialog';

/** Saves the PDF at `path` in the app's cache and hands it to the phone's viewer (which can share or save it). */
export async function openPdf(path: string, fallbackName: string, title: string) {
  const { bytes, filename } = await apiFile(path);
  const file = new File(Paths.cache, filename && /\.pdf$/i.test(filename) ? filename.replace(/[^A-Za-z0-9._-]/g, '_') : fallbackName);
  file.create({ overwrite: true });
  await file.write(new Uint8Array(bytes));
  if (await File.canPreview(file, { mimeType: 'application/pdf' }).catch(() => false)) {
    await File.preview(file, { mimeType: 'application/pdf', title });
    return;
  }
  // No viewer for PDFs: iOS can still share the file itself; Android needs a PDF app.
  if (Platform.OS === 'ios') await Share.share({ url: file.uri, title });
  else Dialog.alert('No app to open PDFs', 'Install a PDF viewer (for example Google Drive) and try again.');
}
