# Mobile database

The Expo app uses an on-device SQLite database named `business.db`. It is stored in the app's private storage and works offline. On startup, `src/db.ts` creates the tables and indexes, enables foreign keys, and inserts default settings without overwriting existing values.

The current app does not connect to the PHP/MySQL API in this folder. `database.sql`, `index.php`, and `config.php` describe a separate XAMPP backend and are not needed to run the mobile app.
