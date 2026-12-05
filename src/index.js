require('dotenv').config();

const express = require('express');
const pgPromise = require('pg-promise');

const app = express();
const PORT = process.env.PORT || 8080;

const pgp = pgPromise();

const db = pgp({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD
});

app.use(express.json());

app.get('/health', async (req, res) => {
    try {
        await db.one('SELECT 1');

        res.status(200).json({
            status: 'ok',
            database: 'connected'
        });
    } catch (error) {
        res.status(503).json({
            status: 'error',
            database: 'unavailable'
        });
    }
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is running on port ${PORT}`);
});