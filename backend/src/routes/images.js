const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs').promises;
const crypto = require('crypto');
const dataStorage = require('../services/storage');
const pictureNames = require('../services/pictureNames');

// Ensure uploads directory exists
// OBS_UPLOADS_DIR: another folder (a test server); else backend/uploads
const uploadsDir = process.env.OBS_UPLOADS_DIR || path.join(__dirname, '../../uploads');
fs.mkdir(uploadsDir, { recursive: true }).catch(console.error);

// Multer configuration for temporary storage
const storage = multer.diskStorage({
  destination: uploadsDir,
  filename: (req, file, cb) => {
    // Temporary filename for processing
    const uniqueName = crypto.randomBytes(16).toString('hex') + '_temp' + path.extname(file.originalname);
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: parseInt(process.env.MAX_FILE_SIZE) || 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only PNG, JPG, GIF, and WebP are allowed.'));
    }
  }
});

// Get all images
router.get('/', async (req, res) => {
  await pictureNames.inStep();
  const images = await dataStorage.getImages();
  res.json({
    success: true,
    data: { images }
  });
});

// Upload image — into the Grimoire's image library (2026-12-07: one library for every place; grimoire.piogino.ch),
// with this server's media key: in no campaign, players only; Adenai's CMS takes it into its set by itself. This library keeps an entry for it; the display gets the files through this server
// (routes/adenaiMedia.js — a picture in this library counts as in use). Deleting the entry here leaves the picture
// in the Grimoire. The Grimoire away: the upload fails, nothing is kept only here.
const GRIMOIRE = (process.env.GRIMOIRE_URL || 'https://grimoire.piogino.ch').replace(/\/+$/, '');
async function uploadToGrimoire(file) {
  const form = new FormData();
  form.append('images', new Blob([await fs.readFile(file.path)], { type: file.mimetype }), file.originalname);
  form.append('credits', 'Uploaded via the OBS controller');
  const r = await fetch(`${GRIMOIRE}/api/media/upload`, {
    method: 'POST', headers: { 'X-Media-Key': process.env.ADENAI_MEDIA_KEY || '' }, body: form, signal: AbortSignal.timeout(120000),
  }).catch(() => { throw Object.assign(new Error('the Grimoire can\'t be reached'), { status: 502 }); });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data?.images?.[0]) throw Object.assign(new Error(data?.error || `The Grimoire answered ${r.status}`), { status: 502 });
  return data.images[0];
}

router.post('/upload', upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({
      success: false,
      error: { message: 'No file uploaded' }
    });
  }

  try {
    const g = await uploadToGrimoire(req.file);
    const baseUrl = process.env.API_BASE_URL || 'https://api.piogino.ch/obs';
    const via = (size) => (size?.file ? `${baseUrl}/api/adenai-media/${size.file}` : null);
    const shown = g.sizes.large || g.sizes.original || g.sizes.medium;
    const imageData = {
      id: Date.now(),
      originalName: g.title || req.file.originalname, // the picture's name (services/pictureNames.js)
      url: via(shown),
      thumbnailUrl: via(g.sizes.small || g.sizes.thumbnail),
      width: shown?.width,
      height: shown?.height,
      type: 'grimoire',
      grimoireId: g.id,
      mimeType: 'image/webp',
      originalSize: req.file.size,
      createdAt: new Date().toISOString(),
      format: 'webp'
    };

    await dataStorage.addImage(imageData);
    console.log(`📤 Image uploaded to the Grimoire: ${req.file.originalname} (${g.id})`);
    res.status(201).json({ success: true, data: imageData });
  } catch (error) {
    console.error('Error uploading image to the Grimoire:', error.message);
    res.status(error.status === 502 ? 502 : 500).json({
      success: false,
      error: { message: error.status === 502 ? `Not uploaded: ${error.message}` : 'Failed to process uploaded image' }
    });
  } finally {
    fs.unlink(req.file.path).catch(() => {}); // the upload's temporary file
  }
});

// Add image by URL
router.post('/url', async (req, res) => {
  const { url, name } = req.body;

  if (!url) {
    return res.status(400).json({
      success: false,
      error: { message: 'URL is required' }
    });
  }

  const imageData = {
    id: Date.now(),
    url,
    originalName: name || 'External Image',
    type: 'url',
    createdAt: new Date().toISOString()
  };

  await dataStorage.addImage(imageData);

  console.log(`🔗 Image added from URL: ${url}`);

  res.status(201).json({
    success: true,
    data: imageData
  });
});

// Rename an image — a picture of the Grimoire's: there too, and so in the campaigns (services/pictureNames.js); the
// Grimoire away: not renamed, so the names never drift apart
router.put('/:id', async (req, res) => {
  const imageId = parseInt(req.params.id);
  const { originalName, name } = req.body;

  if (!originalName && !name) {
    return res.status(400).json({
      success: false,
      error: { message: 'originalName or name is required' }
    });
  }

  const newName = String(name || originalName).trim().slice(0, 200); // Support both 'name' and 'originalName' fields
  if (!newName) return res.status(400).json({ success: false, error: { message: 'originalName or name is required' } });
  const image = (await dataStorage.getImages()).find((i) => i.id === imageId);
  try {
    if (image) await pictureNames.rename(image, newName);
  } catch (error) {
    return res.status(502).json({ success: false, error: { message: `Not renamed: ${error.message}` } });
  }
  const updatedImage = await dataStorage.updateImage(imageId, { originalName: newName });

  if (!updatedImage) {
    return res.status(404).json({
      success: false,
      error: { message: 'Image not found' }
    });
  }

  console.log(`✏️  Image renamed: ${updatedImage.originalName} (ID: ${imageId})`);

  res.json({
    success: true,
    data: updatedImage,
    message: 'Image updated successfully'
  });
});

// Delete image
router.delete('/:id', async (req, res) => {
  const imageId = parseInt(req.params.id);
  const image = await dataStorage.deleteImage(imageId);

  if (!image) {
    return res.status(404).json({
      success: false,
      error: { message: 'Image not found' }
    });
  }

  // Remove files only once the library no longer references them
  for (const filename of [image.type === 'uploaded' && image.filename, image.thumbnailFilename]) {
    if (!filename) continue;
    try {
      await fs.unlink(path.join(uploadsDir, filename));
      console.log(`🗑️  Image file deleted: ${filename}`);
    } catch (error) {
      console.error('Failed to delete file:', error);
    }
  }

  res.json({
    success: true,
    message: 'Image deleted successfully'
  });
});

module.exports = router;
