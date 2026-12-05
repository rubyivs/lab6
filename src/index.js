require('dotenv').config();

const express = require('express');
const pgPromise = require('pg-promise');
const swaggerUi = require('swagger-ui-express');
const yaml = require('js-yaml');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 8080);
const BASE_URL = process.env.BASE_URL || 'http://localhost:8080';

const pgp = pgPromise();

const db = pgp({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD
});

app.use(express.json());

// Підключення Swagger UI
const swaggerDocument = yaml.load(
    fs.readFileSync(
        path.join(__dirname, '../openapi.yaml'),
        'utf8'
    )
);

app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));

// Формування повідомлення про помилку
function sendError(res, status, code, message) {
    return res.status(status).json({
        error: {
            code: code,
            message: message
        }
    });
}

// Перевірка URL
function isValidUrl(value) {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) {
        return false;
    }

    try {
        const url = new URL(value);

        return url.protocol === 'http:' ||
               url.protocol === 'https:';
    } catch {
        return false;
    }
}

// Генерація короткого коду
function generateCode() {
    return crypto.randomBytes(3).toString('hex');
}

// Перевірка власного короткого коду
const reservedCodes = ['api', 'docs', 'health'];

function isValidAlias(alias) {
    return typeof alias === 'string' &&
        /^[A-Za-z0-9_-]{3,30}$/.test(alias) &&
        !reservedCodes.includes(alias.toLowerCase());
}

// Формування об'єкта посилання
function formatLink(link) {
    return {
        id: Number(link.id),
        shortCode: link.short_code,
        originalUrl: link.original_url,
        shortUrl: `${BASE_URL}/${link.short_code}`,
        createdAt: link.created_at,
        clicks: Number(link.clicks)
    };
}

// 1. Перевірка стану сервера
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

// 2. Створення короткого посилання
app.post('/api/links', async (req, res) => {
    const { url, alias } = req.body || {};

    if (!isValidUrl(url)) {
        return sendError(
            res,
            400,
            'INVALID_URL',
            'Некоректна URL-адреса'
        );
    }

    if (alias !== undefined && !isValidAlias(alias)) {
        return sendError(
            res,
            400,
            'INVALID_ALIAS',
            'Некоректний короткий код'
        );
    }

    const attempts = alias === undefined ? 5 : 1;

    for (let i = 0; i < attempts; i++) {
        const shortCode = alias ?? generateCode();

        const link = await db.oneOrNone(
            `INSERT INTO links (short_code, original_url)
             VALUES ($1, $2)
             ON CONFLICT (short_code) DO NOTHING
             RETURNING *`,
            [shortCode, url]
        );

        if (link) {
            res.location(`${BASE_URL}/api/links/${shortCode}`);

            return res.status(201).json(formatLink(link));
        }

        if (alias !== undefined) {
            return sendError(
                res,
                409,
                'ALIAS_CONFLICT',
                'Короткий код уже використовується'
            );
        }
    }

    return sendError(
        res,
        500,
        'CODE_GENERATION_FAILED',
        'Не вдалося створити унікальний код'
    );
});

// 3. Отримання всіх посилань
app.get('/api/links', async (req, res) => {
    const links = await db.any(
        `SELECT * FROM links
         ORDER BY created_at DESC, id DESC`
    );

    res.status(200).json({
        links: links.map(formatLink)
    });
});

// 4. Отримання одного посилання
app.get('/api/links/:code', async (req, res) => {
    const code = req.params.code;

    const link = await db.oneOrNone(
        'SELECT * FROM links WHERE short_code = $1',
        [code]
    );

    if (!link) {
        return sendError(
            res,
            404,
            'LINK_NOT_FOUND',
            'Посилання не знайдено'
        );
    }

    res.status(200).json(formatLink(link));
});

// 5. Редагування посилання
app.patch('/api/links/:code', async (req, res) => {
    const code = req.params.code;
    const { url } = req.body || {};

    if (!isValidUrl(url)) {
        return sendError(
            res,
            400,
            'INVALID_URL',
            'Некоректна URL-адреса'
        );
    }

    const link = await db.oneOrNone(
        `UPDATE links
         SET original_url = $1
         WHERE short_code = $2
         RETURNING *`,
        [url, code]
    );

    if (!link) {
        return sendError(
            res,
            404,
            'LINK_NOT_FOUND',
            'Посилання не знайдено'
        );
    }

    res.status(200).json(formatLink(link));
});

// 6. Видалення посилання
app.delete('/api/links/:code', async (req, res) => {
    const code = req.params.code;

    const link = await db.oneOrNone(
        `DELETE FROM links
         WHERE short_code = $1
         RETURNING *`,
        [code]
    );

    if (!link) {
        return sendError(
            res,
            404,
            'LINK_NOT_FOUND',
            'Посилання не знайдено'
        );
    }

    res.status(204).end();
});

// 7. Перенаправлення за коротким посиланням
app.get('/:code', async (req, res) => {
    const code = req.params.code;

    const link = await db.oneOrNone(
        `UPDATE links
         SET clicks = clicks + 1
         WHERE short_code = $1
         RETURNING *`,
        [code]
    );

    if (!link) {
        return sendError(
            res,
            404,
            'LINK_NOT_FOUND',
            'Посилання не знайдено'
        );
    }

    res.set('Cache-Control', 'no-store');
    res.location(link.original_url);
    res.status(302).end();
});

// Обробка невідомих маршрутів
app.use((req, res) => {
    sendError(
        res,
        404,
        'ROUTE_NOT_FOUND',
        'Маршрут не знайдено'
    );
});

// Централізована обробка помилок
app.use((err, req, res, next) => {
    if (res.headersSent) {
        return next(err);
    }

    if (err.type === 'entity.parse.failed') {
        return sendError(
            res,
            400,
            'INVALID_JSON',
            'Некоректний JSON'
        );
    }

    console.error(err.message);

    sendError(
        res,
        500,
        'INTERNAL_SERVER_ERROR',
        'Внутрішня помилка сервера'
    );
});

// Запуск сервера
app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is running on port ${PORT}`);
    console.log(`Swagger UI: ${BASE_URL}/docs`);
});