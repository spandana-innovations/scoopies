import { Router } from "express";
import { requireAuth } from "../auth";
import {
  listDeliveryStaff,
  createDeliveryStaff,
  setDeliveryStaffActive,
} from "../../db/deliveryStaff";

export const staffRouter = Router();
staffRouter.use(requireAuth);

staffRouter.get("/staff", (req, res) => {
  const flash = req.session.flash;
  req.session.flash = undefined;
  res.render("staff", {
    title: "Delivery staff",
    staff: listDeliveryStaff(true),
    flash,
  });
});

staffRouter.post("/staff", (req, res) => {
  const { name, phone } = req.body as Record<string, string>;
  if (name?.trim()) {
    createDeliveryStaff(name.trim(), phone?.trim() || null);
    req.session.flash = { type: "success", message: `Added ${name}.` };
  } else {
    req.session.flash = { type: "error", message: "Name is required." };
  }
  res.redirect("/staff");
});

staffRouter.post("/staff/:id/active", (req, res) => {
  const id = Number(req.params.id);
  const active = req.body.active === "1";
  setDeliveryStaffActive(id, active);
  res.redirect("/staff");
});
