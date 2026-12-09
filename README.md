# GATE CS PYQ & CBT Mock Simulator

A full-featured GATE Computer Science (CS/IT) Previous Year Question bank (2007–2026, 32 papers, 2,115 questions) with a realistic TCS iON-style CBT Mock Exam simulator, per-user progress persistence in MongoDB, Light/Dark themes, Settings, and Admin user management.

## Features
- **2,115 PYQs across 32 GATE CS Papers (2007–2026)** categorized across 11 canonical GATE CS subjects.
- **CBT Mock Test Simulator**: 180-minute official paper mocks or custom subject/count mocks with section switching, question palette (Answered, Not Answered, Marked for Review, Not Visited), virtual scientific calculator, NAT keypad, Question Paper view, and Light/Dark themes.
- **Subject-wise PYQ Practice**: Filter by Subject, Paper, Type (`MCQ` / `MSQ` / `NAT`), Status, or search text; view cropped question images, check official answers, and bookmark questions.
- **User Accounts, Settings & Admin Panel**: Sign up / log in with email & password, save tests/practice/bookmarks per user in MongoDB (`GateCSE`), switch Light/Dark theme, update email or reset password in Settings, and view users/progress in Admin.

## Quick Setup
1. **Install dependencies:**
   ```bash
   pip install -r requirements.txt
   ```
2. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in your `MONGODB_URI`, `MONGODB_DB_NAME`, and `PORT` (user and admin credentials are stored directly in MongoDB `users`).
3. **Seed MongoDB (optional if already seeded):**
   ```bash
   python seed_mongo.py
   ```
4. **Run the server:**
   ```bash
   python server.py
   ```
   Open `http://127.0.0.1:8000/`.

> **Note on Images (`images/`):** Cropped question PNGs (`2,157` files, ~265 MB) are excluded from Git via `.gitignore` so they can be hosted on a CDN (such as Cloudflare R2) or served from a local `images/` directory.
