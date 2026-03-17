// lib/storage.js
// AWS S3 file storage utilities

const AWS = require('aws-sdk');
const { randomUUID } = require('crypto');
const path = require('path');

const s3 = new AWS.S3({
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  region: process.env.AWS_REGION || 'us-east-1',
});

const CONTRACTOR_BUCKET = process.env.S3_CONTRACTOR_BUCKET || 'user-contracts';
const CAMPAIGN_BUCKET = process.env.S3_CAMPAIGN_BUCKET || 'campaign-contracts';
const SIGNED_URL_EXPIRY_SECONDS = parseInt(
  process.env.STORAGE_SIGNED_URL_EXPIRY_SECONDS || '600',
  10
);

function isHttpUrl(v) {
  return typeof v === 'string' && /^https?:\/\//i.test(v);
}

/**
 * Upload file to S3 and return the S3 object key
 */
async function uploadFile(bucket, originalFilename, fileBuffer, mimetype) {
  const ext = path.extname(originalFilename) || '';
  const fileName = `${randomUUID()}${ext}`;
  const key = `${bucket}/${fileName}`;

  const params = {
    Bucket: process.env.S3_BUCKET_NAME,
    Key: key,
    Body: fileBuffer,
    ContentType: mimetype,
    ACL: 'private',
  };

  try {
    await s3.upload(params).promise();
    return key;
  } catch (err) {
    console.error(`Error uploading to S3 ${bucket}:`, err);
    throw err;
  }
}

/**
 * Generate a signed URL for private S3 objects
 * Returns null if pathOrUrl is already a public HTTP URL
 */
async function getSignedUrl(bucket, pathOrKey) {
  if (!pathOrKey) return null;
  if (isHttpUrl(pathOrKey)) return pathOrKey; // legacy public URL

  try {
    const params = {
      Bucket: process.env.S3_BUCKET_NAME,
      Key: pathOrKey,
      Expires: SIGNED_URL_EXPIRY_SECONDS,
    };

    const url = s3.getSignedUrl('getObject', params);
    return url;
  } catch (err) {
    console.error(`Error generating signed URL for ${pathOrKey}:`, err);
    return null;
  }
}

module.exports = {
  uploadFile,
  getSignedUrl,
  CONTRACTOR_BUCKET,
  CAMPAIGN_BUCKET,
};
