const Supplier = require("../models/Supplier");

// A supplier name as stored: trimmed, inner runs of spaces collapsed to one.
// Together with the case-insensitive unique index on Supplier.name, "ABC
// Farm", "abc  farm " and " ABC FARM" are all the same supplier.
const cleanSupplierName = (value) => String(value ?? "").trim().replace(/\s+/g, " ");
const SUPPLIER_NAME_MAX = 100;
const findSupplierByName = (name) =>
  Supplier.findOne({ name }).collation({ locale: "en", strength: 2 });

exports.listSuppliers = async (req, res) => {
  try {
    const suppliers = await Supplier.find().sort({ name: 1 });
    return res.json({ success: true, suppliers });
  } catch (error) {
    console.error(error);
    return res.status(500).json({
      success: false,
      message: "Unable to retrieve suppliers.",
      error: error.message,
    });
  }
};

exports.createSupplier = async (req, res) => {
  try {
    const name = cleanSupplierName(req.body.name);
    if (!name) {
      return res.status(400).json({
        success: false,
        message: "Supplier name is required.",
      });
    }
    if (name.length > SUPPLIER_NAME_MAX) {
      return res.status(400).json({
        success: false,
        message: `Supplier name cannot exceed ${SUPPLIER_NAME_MAX} characters.`,
      });
    }

    // Never a second record for the same supplier: the existing one is
    // returned (200, existing: true) so the form can simply select it.
    const existing = await findSupplierByName(name);
    if (existing) {
      return res.status(200).json({
        success: true,
        existing: true,
        message: "Supplier already exists.",
        supplier: existing,
      });
    }

    let supplier;
    try {
      supplier = await Supplier.create({ name });
    } catch (err) {
      // Two requests adding the same name at once: the unique index stops
      // the second one -- return the record the first one created.
      if (err?.code === 11000) {
        const winner = await findSupplierByName(name);
        if (winner) {
          return res.status(200).json({ success: true, existing: true, message: "Supplier already exists.", supplier: winner });
        }
      }
      throw err;
    }
    return res.status(201).json({ success: true, existing: false, supplier });
  } catch (error) {
    console.error(error);
    return res.status(500).json({
      success: false,
      message: "Unable to create supplier.",
      error: error.message,
    });
  }
};

// Server-side resolution used when Add/Edit Flock submits a new supplier
// name directly -- finds the existing supplier case-insensitively, or
// creates it. Always returns the canonical stored name.
exports.resolveSupplierName = async (name) => {
  const trimmed = cleanSupplierName(name);
  if (!trimmed) return null;

  const existing = await findSupplierByName(trimmed);
  if (existing) return existing.name;

  try {
    const created = await Supplier.create({ name: trimmed });
    return created.name;
  } catch (err) {
    if (err?.code === 11000) {
      const winner = await findSupplierByName(trimmed);
      if (winner) return winner.name;
    }
    throw err;
  }
};

exports.cleanSupplierName = cleanSupplierName;