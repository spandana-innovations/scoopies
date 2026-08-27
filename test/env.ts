import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Side-effect module imported FIRST by every test file, so config/DB read an
 * isolated temporary database and safe defaults before any app module loads.
 */
process.env.NODE_ENV = "test";
process.env.DATA_DIR =
  process.env.DATA_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "scoopies-test-"));
process.env.AUTH_DIR =
  process.env.AUTH_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "scoopies-auth-"));
process.env.UPI_VPA = process.env.UPI_VPA ?? "test@upi";
process.env.UPI_PAYEE_NAME = process.env.UPI_PAYEE_NAME ?? "Test Shop";
process.env.SESSION_SECRET = process.env.SESSION_SECRET ?? "test-secret";
process.env.SHOP_NAME = process.env.SHOP_NAME ?? "Test Scoops";
