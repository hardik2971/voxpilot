import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import 'common.dart';

/// A file chosen on the device, ready to upload.
typedef PickedFile = ({List<int> bytes, String name});

/// Lets the user take a photo, choose one from the gallery, or pick a document.
/// [extensions] limits the document picker (without dots, e.g. `['pdf', 'png']`).
/// Returns null when the user cancels.
Future<PickedFile?> pickUploadFile(BuildContext context, {required List<String> extensions, bool allowCamera = true, int maxBytes = 10 * 1024 * 1024}) async {
  final images = extensions.any((e) => const ['png', 'jpg', 'jpeg'].contains(e));
  final source = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        if (allowCamera && images) ListTile(leading: const Icon(Icons.photo_camera_rounded), title: const Text('Take a photo'), onTap: () => Navigator.pop(ctx, 'camera')),
        if (images) ListTile(leading: const Icon(Icons.photo_library_rounded), title: const Text('Choose from photos'), onTap: () => Navigator.pop(ctx, 'gallery')),
        ListTile(
          leading: const Icon(Icons.folder_open_rounded),
          title: const Text('Choose a file'),
          subtitle: Text(extensions.map((e) => e.toUpperCase()).join(', ')),
          onTap: () => Navigator.pop(ctx, 'file'),
        ),
        const SizedBox(height: 8),
      ]),
    ),
  );
  if (source == null) return null;

  PickedFile? picked;
  try {
    if (source == 'file') {
      final f = await FilePicker.pickFile(type: FileType.custom, allowedExtensions: extensions);
      if (f == null) return null;
      picked = (bytes: await f.xFile.readAsBytes(), name: f.name);
    } else {
      final x = await ImagePicker().pickImage(source: source == 'camera' ? ImageSource.camera : ImageSource.gallery, imageQuality: 85, maxWidth: 2400, maxHeight: 2400);
      if (x == null) return null;
      var name = x.name;
      if (!RegExp(r'\.(jpe?g|png)$', caseSensitive: false).hasMatch(name)) name = '$name.jpg';
      picked = (bytes: await x.readAsBytes(), name: name);
    }
  } catch (_) {
    if (context.mounted) context.toast('Couldn’t open that file', error: true);
    return null;
  }

  final ext = picked.name.contains('.') ? picked.name.split('.').last.toLowerCase() : '';
  if (!extensions.contains(ext)) {
    if (context.mounted) context.toast('Unsupported file type. Use ${extensions.map((e) => e.toUpperCase()).join(', ')}.', error: true);
    return null;
  }
  if (picked.bytes.length > maxBytes) {
    if (context.mounted) context.toast('File is larger than ${maxBytes ~/ (1024 * 1024)} MB', error: true);
    return null;
  }
  return picked;
}
