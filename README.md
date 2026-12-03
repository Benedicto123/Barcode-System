# Barcode Inventory

Barcode Inventory is a mobile app for managing a small shop's products and recording cash sales. It is built with Expo, React Native, and TypeScript. The app scans product barcodes with the device camera and stores its data in a local SQLite database, so its core features work offline.

## Features

- Create an owner account and sign in with a PIN.
- Add products with a barcode, price, tax rate, and stock quantity.
- Scan supported barcodes with the camera or enter a barcode manually.
- Build a sale cart, calculate totals, and record cash sales.
- Restrict product management to owner and admin roles; staff can scan and sell.
- Keep product, user, sale, stock movement, and audit data in on-device SQLite.

## Tech stack

- Expo SDK and React Native
- TypeScript
- `expo-camera` for barcode scanning
- `expo-sqlite` for local storage
- PHP and MySQL files for an optional, separate backend

## Getting started

### Requirements

- Node.js and npm
- A compatible Expo development environment or device for running the app

### Install and start

```sh
npm install
npm start
```

Use the Expo CLI prompts to open the app on a configured device or emulator. Android and iOS shortcuts are also available:

```sh
npm run android
npm run ios
```

Run the TypeScript check with:

```sh
npm run typecheck
```

On first launch, create the owner account by entering a name and a PIN of at least four digits.

## Project layout

```text
App.tsx              Main app screens and navigation
src/db.ts            SQLite schema, migrations, and inventory/sales operations
src/security.ts      PIN hashing
src/permissions.ts   Role-based capability checks
api/                 Separate PHP/MySQL API and database schema
```

## Data and backend

The mobile app currently uses its own on-device SQLite database (`business.db`). App data is local to each installation and is not synchronized to GitHub or between collaborators' devices.

The `api/` directory contains a separate PHP/MySQL backend intended for XAMPP. It is **not currently connected to the mobile app**. See [api/README.md](api/README.md) for backend details. The `.env.example` file is a configuration example, not a configured production service.

## Collaborating

After being granted access to this GitHub repository, collaborators can clone it and follow the setup steps above. Repository access lets collaborators view and contribute to the project source; it does not give them access to another person's locally stored app database.
