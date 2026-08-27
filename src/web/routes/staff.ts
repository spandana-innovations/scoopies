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
  const { name, phone, email, id_type, id_number } = req.body as Record<
    string,
    string
  >;
  if (!name?.trim() || !phone?.trim()) {
    req.session.flash = { type: "error", message: "Name and phone number are required." };
    res.redirect("/staff");
    return;
  }
  const idNum = id_number?.trim() || null;
  createDeliveryStaff({
    name: name.trim(),
    phone: phone.trim(),
    email: email?.trim() || null,
    id_type: idNum ? (id_type === "aadhaar" ? "aadhaar" : "licence") : null,
    id_number: idNum,
  });
  req.session.flash = { type: "success", message: `Added ${name}.` };
  res.redirect("/staff");
});

staffRouter.post("/staff/:id/active", (req, res) => {
  const id = Number(req.params.id);
  const active = req.body.active === "1";
  setDeliveryStaffActive(id, active);
  res.redirect("/staff");
});
