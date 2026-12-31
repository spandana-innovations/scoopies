/**
 * Ideal Ice Cream price list — with effect from 01.03.2026.
 * Transcribed from the official 2-page price sheet.
 *
 * Format (one product per line): `Name | Price` (price in rupees).
 * Lines starting with `#` are section comments and are ignored by the importer.
 * Names are made unique across sizes/forms so WhatsApp order-matching stays
 * unambiguous (e.g. "Vanilla" exists as a cone, cup, container and family pack).
 *
 * Item numbers follow line order, so Sundaes and Novelties alternate below to
 * keep every item on its existing menu number; same-named sections are merged.
 *
 * This string doubles as the default content of the admin bulk-import screen,
 * so the whole catalogue can be loaded with a single click.
 */
export const IDEAL_CATALOGUE_CSV = `# ── Bars & Candy ──
Choconutz | 30
Chocodream | 20
Mini Chocodream | 10
More Than Aam | 20
More Than Draksh | 10
Kool Candy Orange | 10
Kool Candy Grape | 10
Surprise Dolly Mango | 20
Surprise Dolly Raspberry | 20
Kulfi Candy | 30
Bella Candy | 10

# ── Konero Cones ──
Butterscotch Konero | 40
Chocolate Konero | 45
Vanilla Konero | 30
Kaju Malai Konero | 50
Black Currant Mini Konero | 20
Strawberry Mini Konero | 20

# ── Slice & Paan ──
Cassata Slice | 50
Marzipaan | 55

# ── Novelties ──
Twister | 40

# ── Sundaes ──
Tripple Sundae | 60

# ── Novelties ──
Man Moh | 55
Matka Kulfi | 50

# ── Sundaes ──
Mini Sundae Strawberry | 25
Mini Sundae Chocolate | 25

# ── Novelties ──
Vanilla Ball | 20

# ── Cups 125ml ──
Ananaas Cup 125ml | 50
Kaju Malai Cup 125ml | 50
Chikku Almond Cup 125ml | 50
Muskmelon Cup 125ml | 50

# ── IDEO Premium Cups 125ml ──
Madagascar Creamy Vanilla Cup 125ml | 40
Argentinian Dulce De Leche Cup 125ml | 50
Hawaiian Fruit Punch Cup 125ml | 50
Persian Shahi Nuts Cup 125ml | 55
Arabian Delight Cup 125ml | 55
American Nutz Cup 125ml | 50
Belgian Chocolate Cup 125ml | 60
Belgian Biscuit Cup 125ml | 60

# ── Container 1 Litre ──
Vanilla Container 1L | 240
Strawberry Container 1L | 240
Chocolate Container 1L | 270
Irish Coffee Container 1L | 270
Ideal Fruity Container 1L | 300
Butterscotch Kaju Container 1L | 300
Black Currant Container 1L | 300
Chocochip Blast Container 1L | 300
Roasted Almond Container 1L | 300
Butterscotch Grand Container 1L | 350
Kulfi Container 1L | 360
Kaju Malai Container 1L | 360

# ── Container 1 Litre (Fruit / Seasonal) ──
Alphonso Mango Container 1L | 270
Ananaas Container 1L | 280
Muskmelon Container 1L | 290
Jackfruit Payasam Container 1L | 320
Chikku Almond Container 1L | 340
Seethaphal Container 1L | 350
Anjeer Delight Container 1L | 370

# ── Container 500ml ──
Vanilla Container 500ml | 130
Strawberry Container 500ml | 130
Chocolate Container 500ml | 150
Butterscotch Kaju Container 500ml | 160
Chikku Container 500ml | 150

# ── Container 1.5 Litre ──
Vanilla Container 1.5L | 350
Strawberry Container 1.5L | 350
Butterscotch Kaju Container 1.5L | 440
Butterscotch Grand Container 1.5L | 500
Alphonso Mango Container 1.5L | 400
Chikku Container 1.5L | 400

# ── Cups (small) ──
Vanilla Cup | 10
Butterscotch Cup | 15
Chikku Cup | 15

# ── Family Pack 1 Litre ──
Vanilla Family Pack 1L | 210
Strawberry Family Pack 1L | 210
Kesar Family Pack 1L | 210
Two-in-One Family Pack 1L | 220
Chocolate Family Pack 1L | 250
Butterscotch Kaju Family Pack 1L | 270
Chikku Family Pack 1L | 270

# ── Family Pack 4 Litre ──
Vanilla Family Pack 4L | 750
Strawberry Family Pack 4L | 750
Kesar Family Pack 4L | 750
Irish Coffee Family Pack 4L | 850
Chocolate Family Pack 4L | 900
Ideal Fruity Family Pack 4L | 950
Black Currant Family Pack 4L | 950
Butterscotch Kaju Family Pack 4L | 950
Pista Family Pack 4L | 950
Butterscotch Grand Family Pack 4L | 1150
Alphonso Mango Family Pack 4L | 850
Ananaas Family Pack 4L | 900
Muskmelon Family Pack 4L | 900
Chikku Family Pack 4L | 900
Anjeer Delight Family Pack 4L | 1200

# ── Lite Packs ──
Vanilla Lite 1L | 170
Vanilla Lite 4L | 570
Strawberry Lite 4L | 570
Pista Lite 4L | 570
Butterscotch Plain Lite 4L | 570
Butterscotch Lite 4L | 650
Mango Lite 4L | 650
Chocolate Lite 4L | 650

# ── Low 'n' Lite (No Added Cane Sugar) ──
Vanilla Low-n-Lite 500ml | 160
Butterscotch Low-n-Lite Cup 125ml | 50
Butterscotch Low-n-Lite 500ml | 160

# ── iPizza (Ice Cream Pizza) ──
iPizza Vanilla | 450
iPizza Chocolate | 450

# ── IDEO Premium Container 800ml ──
Madagascar Creamy Vanilla 800ml | 220
American Nutz 800ml | 280
Arabian Delight 800ml | 280
Argentinian Dulce De Leche 800ml | 280
Hawaiian Fruit Punch 800ml | 280
Persian Shahi Nuts 800ml | 280
Belgian Chocolate 800ml | 330
Belgian Biscuit 800ml | 350

# ── IDEO Premium Bulk Pack 4 Litre ──
Madagascar Creamy Vanilla 4L | 850
American Nutz 4L | 1200
Arabian Delight 4L | 1200
Argentinian Dulce De Leche 4L | 1200
Hawaiian Fruit Punch 4L | 1200
Persian Shahi Nuts 4L | 1200
Belgian Biscuit 4L | 1250
Belgian Chocolate 4L | 1300

# ── 700ml + 700ml (Buy 1 Get 1) ──
Vanilla Lite 700ml + 700ml (B1G1) | 240
Butterscotch Lite 700ml + 700ml (B1G1) | 270
Chocolate Lite 700ml + 700ml (B1G1) | 270
Mango Lite 700ml + 700ml (B1G1) | 270
`;
