const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const canvas = require('canvas');
const faceapi = require('face-api.js');
const sharp = require('sharp');

// Monkey patch face-api environment for Node.js
const { Canvas, Image, ImageData } = canvas;
faceapi.env.monkeyPatch({ Canvas, Image, ImageData });

const app = express();
const port = 3001;

// Setup EJS
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'templates'));

// Setup storage
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = 'static/uploads';
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        cb(null, Date.now() + '-' + file.originalname);
    }
});
const upload = multer({ storage: storage });

// Load models
const modelsPath = path.join(__dirname, 'models');
let modelsLoaded = false;

async function loadModels() {
    await faceapi.nets.ssdMobilenetv1.loadFromDisk(modelsPath);
    await faceapi.nets.faceLandmark68Net.loadFromDisk(modelsPath);
    modelsLoaded = true;
    console.log('Models loaded');
}
loadModels();

// Load Maduro image
const MADURO_PATH = path.join(__dirname, 'static', 'maduro.png');
let maduroImage;
canvas.loadImage(MADURO_PATH).then(img => {
    maduroImage = img;
    console.log('Maduro image loaded');
});

app.use('/static', express.static('static'));
app.use('/uploads', express.static('static/uploads'));

// Helper to resize Maduro without cropping/masking
function createMaduroSprite(width, height) {
    // Ensure dimensions are integers
    const w = Math.ceil(width);
    const h = Math.ceil(height);
    
    const sprite = canvas.createCanvas(w, h);
    const ctx = sprite.getContext('2d');

    // Draw Maduro resized (no mask, preserve full image)
    ctx.drawImage(maduroImage, 0, 0, w, h);
    
    return sprite;
}

app.get('/', (req, res) => {
    res.render('index', { result: null, original: null });
});

app.post('/', upload.single('file'), async (req, res) => {
    if (!req.file) {
        return res.redirect('/');
    }

    if (!modelsLoaded || !maduroImage) {
        return res.status(503).send('System initializing, please wait...');
    }

    try {
        const inputPath = path.resolve(req.file.path);
        const baseName = path.parse(req.file.filename).name;
        console.log('Loading image from:', inputPath);
        
        // Check if file exists
        if (!fs.existsSync(inputPath)) {
            throw new Error('Uploaded file not found at ' + inputPath);
        }

        // Decode with sharp to support many formats (heic/webp/png/jpg) and convert to JPEG buffer
        let imageBuffer;
        try {
            imageBuffer = await sharp(inputPath).jpeg({ quality: 95 }).toBuffer();
        } catch (convErr) {
            throw new Error('Failed to read/convert image: ' + convErr.message);
        }

        // Save a display-friendly copy (JPEG) so the browser can show the original even if the upload was HEIC/WEBP
        const displayOriginal = `display_${baseName}.jpg`;
        const displayOriginalPath = path.join('static', 'uploads', displayOriginal);
        fs.writeFileSync(displayOriginalPath, imageBuffer);

        const img = await canvas.loadImage(imageBuffer);
        console.log('Image loaded. Dimensions:', img.width, img.height);
        
        // Resize if too large to prevent memory issues/timeouts
        let processImg = img;
        const maxDim = 1200;
        if (img.width > maxDim || img.height > maxDim) {
            console.log('Resizing image for processing...');
            const scale = Math.min(maxDim / img.width, maxDim / img.height);
            const newWidth = Math.floor(img.width * scale);
            const newHeight = Math.floor(img.height * scale);
            const resizeCanvas = canvas.createCanvas(newWidth, newHeight);
            const resizeCtx = resizeCanvas.getContext('2d');
            resizeCtx.drawImage(img, 0, 0, newWidth, newHeight);
            processImg = resizeCanvas; // Use the canvas as image source
        }

        // Detect faces
        console.log('Detecting faces...');
        const detections = await faceapi.detectAllFaces(processImg).withFaceLandmarks();
        console.log('Detections:', detections.length);

        if (detections.length > 0) {
            // We need to draw on the ORIGINAL image (or a copy of it)
            // But the detections are on the RESIZED image.
            // We need to scale the detections back up.
            
            const outCanvas = canvas.createCanvas(img.width, img.height);
            const ctx = outCanvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            
            // Calculate scale ratio
            const ratioX = img.width / processImg.width;
            const ratioY = img.height / processImg.height;

            for (const detection of detections) {
                const landmarks = detection.landmarks;
                // Scale landmarks
                const leftEye = landmarks.getLeftEye().map(p => ({ x: p.x * ratioX, y: p.y * ratioY }));
                const rightEye = landmarks.getRightEye().map(p => ({ x: p.x * ratioX, y: p.y * ratioY }));
                
                // Calculate eye centers
                const leftEyeCenter = leftEye.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
                leftEyeCenter.x /= leftEye.length;
                leftEyeCenter.y /= leftEye.length;

                const rightEyeCenter = rightEye.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
                rightEyeCenter.x /= rightEye.length;
                rightEyeCenter.y /= rightEye.length;

                // Calculate angle
                const dy = rightEyeCenter.y - leftEyeCenter.y;
                const dx = rightEyeCenter.x - leftEyeCenter.x;
                const angle = Math.atan2(dy, dx);

                // Calculate size based on detection box (scaled)
                const box = detection.detection.box;
                const boxWidth = box.width * ratioX;
                const boxHeight = box.height * ratioY;
                const boxX = box.x * ratioX;
                const boxY = box.y * ratioY;
                
                // Scale the overlay to tighter bounds (face only, less hair/forehead)
                const faceWidth = boxWidth * 1.05;
                const faceHeight = boxHeight * 1.05;

                // Center of the face
                const centerX = boxX + boxWidth / 2;
                const centerY = boxY + boxHeight / 2;

                // Create a temporary canvas for the rotated Maduro face
                const sprite = createMaduroSprite(faceWidth, faceHeight);

                ctx.save();
                ctx.translate(centerX, centerY);
                ctx.rotate(angle);
                // Draw shadow for depth
                ctx.shadowColor = "rgba(0,0,0,0.5)";
                ctx.shadowBlur = 15;
                ctx.drawImage(sprite, -faceWidth / 2, -faceHeight / 2);
                ctx.restore();
            }

            // Force output filename to be .jpg
            const outputFilename = 'madurofied_' + baseName + '.jpg';
            const outputPath = path.join('static', 'uploads', outputFilename);
            const outStream = fs.createWriteStream(outputPath);
            const stream = outCanvas.createJPEGStream();
            stream.pipe(outStream);

            outStream.on('finish', () => {
                res.render('index', { 
                    original: displayOriginal, 
                    result: outputFilename 
                });
            });
        } else {
             // No face detected, just return original
             res.render('index', { 
                original: displayOriginal, 
                result: displayOriginal 
            });
        }

    } catch (e) {
        console.error('Error details:', e);
        res.status(500).send('Error processing image: ' + e.message);
    }
});

app.listen(port, () => {
    console.log(`Server running at http://localhost:${port}`);
});
