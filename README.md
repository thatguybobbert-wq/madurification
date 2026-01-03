# Madurofication

A simple, clean website that combines user-uploaded images with Nicolas Maduro using AI (Node.js + Face-API.js) technology.

## Setup

1.  **Install Node.js**: Ensure you have Node.js installed.
2.  **Install Dependencies**:
    ```bash
    npm install
    ```
3.  **Download Models**:
    ```bash
    node download_models.js
    ```
4.  **Run the App**:
    ```bash
    node index.js
    ```
5.  **Open in Browser**:
    Go to `http://localhost:3000`

## How it Works

The application uses `face-api.js` (TensorFlow.js) to detect faces and landmarks in the uploaded image. It then intelligently aligns, rotates, and scales a pre-processed image of Nicolas Maduro to match the detected face's eyes and jawline, blending it with a soft mask for a more natural "combined" look.
