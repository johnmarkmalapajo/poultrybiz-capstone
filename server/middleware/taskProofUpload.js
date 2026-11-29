const multer = require("multer");

// Task Photo Proof of Completion upload.
//
// The photo is kept in memory only for the request and then saved in
// MongoDB on its task occurrence (TaskOccurrence.photoProofImage) -- the
// same permanent storage PoultryBiz already uses for profile pictures and
// the farm logo. Nothing is written to the server's disk: Render's disk
// (uploads/) is temporary and is wiped on every redeploy / restart, which
// is how older proofs (saved only as files) were lost.
//
// Only real image types are accepted here (and the controller checks the
// file's actual content too), up to 5 MB -- well under MongoDB's 16 MB
// document limit.
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

const fileFilter = (req, file, cb) => {
  if (ALLOWED_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Only JPG, PNG, WEBP or GIF images are allowed for Photo Proof of Completion."), false);
  }
};

const uploadTaskProof = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
});

module.exports = uploadTaskProof;