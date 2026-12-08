const express = require('express');
const pool = require('./database');

const app = express();
app.use(express.json());

const ADMIN_KEY = 'admin123';

function verificarAdmin(req, res, next) {
    const chave = req.headers['x-admin-key'];
    if (!chave || chave !== ADMIN_KEY) {
        return res.status(403).json({
            erro: 'Acesso negado. Envie o header x-admin-key válido.'
        });
    }
    next();
}

// POST / clientes
app.post('/clientes', async (req, res) => {
    const { nome, altura, nascimento, cidade_id } = req.body;

    if (!nome || !cidade_id) {
        return res.status(400).json({ erro: 'Campos nome e cidade_id são obrigatórios.' });
    }

    try {
        const [result] = await pool.query(
            'INSERT INTO clientes (nome, altura, nascimento, cidade_id) VALUES (?, ?, ?, ?)',
            [nome, altura || null, nascimento || null, cidade_id]
        );
        res.status(201).json({
            mensagem: 'Cliente cadastrado com sucesso!',
            id: result.insertId
        });
    } catch (error) {
        if (error.code === 'ER_NO_REFERENCED_ROW_2') {
            return res.status(400).json({ erro: 'A cidade_id informada não existe.' });
        }
        res.status(500).json({ erro: 'Erro interno ao cadastrar cliente.', detalhes: error.message });
    }
});

// GET / produtos
app.get('/produtos', async (req, res) => {
    try {
        const [produtos] = await pool.query(`
            SELECT p.id, p.nome, p.preco, p.quantidade, c.nome AS categoria
            FROM produtos p
            INNER JOIN categorias c ON p.categoria_id = c.id
            WHERE p.quantidade > 0
        `);
        res.status(200).json(produtos);
    } catch (error) {
        res.status(500).json({ erro: 'Erro ao buscar produtos.', detalhes: error.message });
    }
});

// POST /pedidos
app.post('/pedidos', async (req, res) => {
    const { cliente_id, endereco, itens } = req.body;

    if (!cliente_id || !endereco || !Array.isArray(itens) || itens.length === 0) {
        return res.status(400).json({
            erro: 'Requisição inválida. Informe cliente_id, endereco e a lista de itens.'
        });
    }

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [pedidoResult] = await connection.query(
            'INSERT INTO pedidos (horario, endereco, cliente_id) VALUES (NOW(), ?, ?)',
            [endereco, cliente_id]
        );
        const pedidoId = pedidoResult.insertId;

        for (const item of itens) {
            const [rows] = await connection.query(
                'SELECT preco, quantidade FROM produtos WHERE id = ? FOR UPDATE',
                [item.produto_id]
            );

            if (rows.length === 0) {
                throw new Error(`Produto ID ${item.produto_id} não encontrado.`);
            }

            if (item.quantidade <= 0 || rows[0].quantidade < item.quantidade) {
                throw new Error(`Estoque insuficiente para o produto ID ${item.produto_id}.`);
            }

            await connection.query(
                'INSERT INTO pedidos_produtos (pedido_id, produto_id, preco, quantidade) VALUES (?, ?, ?, ?)',
                [pedidoId, item.produto_id, rows[0].preco, item.quantidade]
            );

            await connection.query(
                'UPDATE produtos SET quantidade = quantidade - ? WHERE id = ?',
                [item.quantidade, item.produto_id]
            );
        }

        await connection.commit();
        res.status(201).json({
            mensagem: 'Pedido realizado com sucesso!',
            pedido_id: pedidoId
        });
    } catch (error) {
        await connection.rollback();
        res.status(400).json({ erro: error.message });
    } finally {
        connection.release();
    }
});

// GET /clientes/:id/pedidos
app.get('/clientes/:id/pedidos', async (req, res) => {
    const { id } = req.params;

    try {
        const [pedidos] = await pool.query(
            'SELECT id, horario, endereco FROM pedidos WHERE cliente_id = ? ORDER BY horario DESC',
            [id]
        );

        for (const pedido of pedidos) {
            const [itens] = await pool.query(`
                SELECT pp.produto_id, p.nome, pp.preco, pp.quantidade
                FROM pedidos_produtos pp
                INNER JOIN produtos p ON pp.produto_id = p.id
                WHERE pp.pedido_id = ?
            `, [pedido.id]);
            pedido.itens = itens;
        }

        res.status(200).json(pedidos);
    } catch (error) {
        res.status(500).json({ erro: 'Erro ao listar pedidos.', detalhes: error.message });
    }
});


// POST /admin/produtos
app.post('/admin/produtos', verificarAdmin, async (req, res) => {
    const { nome, preco, quantidade, categoria_id } = req.body;

    if (!nome || preco == null || quantidade == null || !categoria_id) {
        return res.status(400).json({ erro: 'Preencha nome, preco, quantidade e categoria_id.' });
    }

    try {
        const [result] = await pool.query(
            'INSERT INTO produtos (nome, preco, quantidade, categoria_id) VALUES (?, ?, ?, ?)',
            [nome, preco, quantidade, categoria_id]
        );
        res.status(201).json({ mensagem: 'Produto criado com sucesso!', id: result.insertId });
    } catch (error) {
        res.status(400).json({ erro: 'Erro ao criar produto. Verifique a categoria_id.', detalhes: error.message });
    }
});

// PUT /admin/produtos/:id
app.put('/admin/produtos/:id', verificarAdmin, async (req, res) => {
    const { id } = req.params;
    const { nome, preco, quantidade, categoria_id } = req.body;

    if (!nome || preco == null || quantidade == null || !categoria_id) {
        return res.status(400).json({ erro: 'Todos os campos são obrigatórios.' });
    }

    try {
        const [result] = await pool.query(
            'UPDATE produtos SET nome = ?, preco = ?, quantidade = ?, categoria_id = ? WHERE id = ?',
            [nome, preco, quantidade, categoria_id, id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ erro: 'Produto não encontrado.' });
        }

        res.status(200).json({ mensagem: 'Produto atualizado com sucesso!' });
    } catch (error) {
        res.status(400).json({ erro: 'Erro ao atualizar produto.', detalhes: error.message });
    }
});

// DELETE /admin/produtos/:id
app.delete('/admin/produtos/:id', verificarAdmin, async (req, res) => {
    const { id } = req.params;

    try {
        const [result] = await pool.query('DELETE FROM produtos WHERE id = ?', [id]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ erro: 'Produto não encontrado.' });
        }

        res.status(200).json({ mensagem: 'Produto excluído com sucesso!' });
    } catch (error) {
        if (error.code === 'ER_ROW_IS_REFERENCED_2') {
            return res.status(400).json({ erro: 'Produto vinculado a pedidos não pode ser excluído.' });
        }
        res.status(500).json({ erro: 'Erro ao excluir produto.', detalhes: error.message });
    }
});

// GET /admin/pedidos
app.get('/admin/pedidos', verificarAdmin, async (req, res) => {
    try {
        const [pedidos] = await pool.query(`
            SELECT p.id, p.horario, p.endereco, c.nome AS cliente
            FROM pedidos p
            INNER JOIN clientes c ON p.cliente_id = c.id
            ORDER BY p.horario DESC
        `);

        for (const pedido of pedidos) {
            const [itens] = await pool.query(`
                SELECT pp.produto_id, pr.nome, pp.preco, pp.quantidade
                FROM pedidos_produtos pp
                INNER JOIN produtos pr ON pp.produto_id = pr.id
                WHERE pp.pedido_id = ?
            `, [pedido.id]);
            pedido.itens = itens;
        }

        res.status(200).json(pedidos);
    } catch (error) {
        res.status(500).json({ erro: 'Erro ao consultar pedidos.', detalhes: error.message });
    }
});

// DELETE /admin/pedidos/:id
app.delete('/admin/pedidos/:id', verificarAdmin, async (req, res) => {
    const { id } = req.params;

    try {
        const [result] = await pool.query('DELETE FROM pedidos WHERE id = ?', [id]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ erro: 'Pedido não encontrado.' });
        }

        res.status(200).json({ mensagem: 'Pedido excluído com sucesso!' });
    } catch (error) {
        res.status(500).json({ erro: 'Erro ao excluir pedido.', detalhes: error.message });
    }
});

const PORT = 3000;
app.listen(PORT, () => {
    console.log(`API rodando em http://localhost:${PORT}`);
});
