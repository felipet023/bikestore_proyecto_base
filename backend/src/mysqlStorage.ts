import mysql, { type PoolConnection } from 'mysql2/promise';
import type {
  CartItem,
  ContactMessage,
  Order,
  Product,
  ProductReview,
  User,
} from '../../frontend/src/types';

export interface CuentaAlmacenada {
  user: User;
  passwordHash: string;
  passwordSalt: string;
}

export interface EstadoAplicacion {
  cuentas: CuentaAlmacenada[];
  productos: Product[];
  pedidos: Order[];
  resenas: ProductReview[];
  mensajes: ContactMessage[];
  carritos: Array<[string, CartItem[]]>;
  sesiones: Array<[string, { email: string; expiresAt: number }]>;
  verificaciones: Array<[string, { codeHash: string; expiresAt: number }]>;
  restablecimientos: Array<[string, { codeHash: string; expiresAt: number }]>;
}

const puerto = Number(process.env.DB_PORT || 3306);
const baseDatos = process.env.DB_NAME || 'tuki_bikes';

export const conexion = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number.isFinite(puerto) ? puerto : 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: baseDatos,
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
  queueLimit: 0,
  charset: 'utf8mb4',
  dateStrings: true,
});


function fechaMysql(valor: string | undefined | null): string | null {
  if (!valor) return null;
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) {
    return /^\d{4}-\d{2}-\d{2}$/.test(valor) ? `${valor} 00:00:00` : null;
  }
  return fecha.toISOString().slice(0, 19).replace('T', ' ');
}

function fechaIso(valor: string | Date | null | undefined): string {
  if (!valor) return new Date().toISOString();
  const texto = valor instanceof Date ? valor.toISOString() : String(valor);
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return `${texto}T00:00:00.000Z`;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(texto)) return `${texto.replace(' ', 'T')}Z`;
  return texto;
}

function slug(valor: string): string {
  const normalizado = valor.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return normalizado.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 55) || 'sin_clasificar';
}

function estadoId(estado: string): string {
  return estado || 'pending';
}

function estadoCuenta(valor: unknown): User['accountStatus'] {
  return valor === 'pending' || valor === 'inactive' ? valor : 'active';
}

export async function comprobarConexion(): Promise<void> {
  await conexion.query('SELECT 1 AS conexion_ok');
}

export async function cargarEstado(): Promise<EstadoAplicacion> {
  const [usuarios] = await conexion.query<any[]>(`
    SELECT u.*, r.codigo_rol
    FROM usuario u
    INNER JOIN rol r ON r.id_rol = u.id_rol
    ORDER BY u.fecha_registro DESC
  `);

  const [productosDb] = await conexion.query<any[]>(`
    SELECT p.*, c.nombre_categoria
    FROM producto p
    INNER JOIN categoria c ON c.id_categoria = p.id_categoria
    ORDER BY p.fecha_registro DESC, p.id_producto
  `);

  const [pedidosDb] = await conexion.query<any[]>(`
    SELECT p.*, e.codigo_estado, u.nombre AS nombre_usuario,
           pg.estado_pago AS pago_estado, pg.metodo_pago AS pago_metodo,
           pg.codigo_transaccion AS pago_codigo, pg.fecha_pago, pg.valor_pago AS pago_valor
    FROM pedido p
    INNER JOIN estado_pedido e ON e.id_estado = p.id_estado
    INNER JOIN usuario u ON u.id_usuario = p.id_usuario
    LEFT JOIN pago pg ON pg.id_pedido = p.id_pedido
    ORDER BY p.fecha_pedido DESC
  `);

  const [detallesDb] = await conexion.query<any[]>(`
    SELECT d.id_pedido, d.id_producto, pr.nombre AS nombre_producto,
           d.cantidad, d.precio_unitario, d.subtotal
    FROM detalle_pedido d
    INNER JOIN producto pr ON pr.id_producto = d.id_producto
    ORDER BY d.id_pedido
  `);

  const cuentas: CuentaAlmacenada[] = usuarios.map((fila) => {
    // clave_hash guarda "sal|hash" porque el modelo no tiene columna para la sal.
    const guardada = String(fila.clave_hash || '');
    const corte = guardada.indexOf('|');
    return {
      user: {
        id: String(fila.id_usuario),
        name: String(fila.nombre),
        document: String(fila.documento || ''),
        email: String(fila.correo).toLowerCase(),
        role: fila.codigo_rol === 'admin' ? 'admin' : 'customer',
        active: fila.estado_cuenta !== 'inactive',
        accountStatus: estadoCuenta(fila.estado_cuenta),
        createdAt: String(fila.fecha_registro || '').slice(0, 10),
        lastAccessAt: fila.ultimo_acceso ? String(fila.ultimo_acceso).slice(0, 10) : undefined,
        orders: 0,
        totalSpent: 0,
      },
      passwordHash: corte >= 0 ? guardada.slice(corte + 1) : guardada,
      passwordSalt: corte >= 0 ? guardada.slice(0, corte) : '',
    };
  });

  const productos: Product[] = productosDb.map((fila) => {
    const descuento = Number(fila.descuento || 0);
    return {
      id: String(fila.id_producto),
      name: String(fila.nombre),
      brand: 'Sin marca',
      category: String(fila.nombre_categoria),
      price: Number(fila.precio),
      normalPrice: Number(fila.precio),
      originalPrice: fila.precio_anterior == null ? undefined : Number(fila.precio_anterior),
      promoType: descuento > 0 ? 'percentage' : undefined,
      discountPercent: descuento > 0 ? descuento : undefined,
      specialPrice: undefined,
      promoStartDate: undefined,
      promoEndDate: undefined,
      description: String(fila.descripcion || ''),
      material: '',
      specs: {},
      imageUrl: String(fila.imagen || ''),
      additionalImageUrls: [],
      stock: Number(fila.existencias || 0),
      stockMinimo: Number(fila.stock_minimo || 0),
      active: Boolean(fila.estado_producto),
      sold: 0,
      rating: 0,
      reviews: 0,
      createdAt: fila.fecha_registro ? String(fila.fecha_registro).slice(0, 10) : undefined,
      updatedAt: fila.fecha_actualizacion ? String(fila.fecha_actualizacion).slice(0, 10) : undefined,
    };
  });

  const detallePorPedido = new Map<string, any[]>();
  for (const detalle of detallesDb) {
    const lista = detallePorPedido.get(String(detalle.id_pedido)) || [];
    lista.push(detalle);
    detallePorPedido.set(String(detalle.id_pedido), lista);
  }

  const pedidos: Order[] = pedidosDb.map((fila) => {
    const detalles = detallePorPedido.get(String(fila.id_pedido)) || [];
    const subtotal = detalles.reduce((suma, d) => suma + Number(d.subtotal || 0), 0);
    const total = fila.pago_valor != null ? Number(fila.pago_valor) : subtotal;
    return {
      id: String(fila.numero_pedido || fila.id_pedido),
      userId: String(fila.id_usuario),
      userName: String(fila.nombre_usuario || ''),
      items: detalles.map((d) => ({
        productId: String(d.id_producto),
        name: String(d.nombre_producto || ''),
        quantity: Number(d.cantidad),
        price: Number(d.precio_unitario),
      })),
      subtotal,
      shippingCost: Math.max(0, total - subtotal),
      total,
      status: fila.codigo_estado,
      date: String(fila.fecha_pedido || '').slice(0, 10),
      createdAt: fechaIso(fila.fecha_pedido),
      paymentMethod: String(fila.pago_metodo || 'TARJETA'),
      paymentStatus: fila.pago_estado || 'Pendiente',
      transactionCode: fila.pago_codigo || undefined,
      paidAt: fila.fecha_pago ? fechaIso(fila.fecha_pago) : undefined,
      shipping: {
        name: String(fila.nombre_usuario || ''),
        email: '',
        phone: '',
        city: String(fila.ciudad || ''),
        neighborhood: '',
        address: String(fila.direccion_casa || ''),
        notes: String(fila.mensaje_contacto || ''),
      },
    };
  });

  // Reseñas, mensajes, carritos y tokens no existen en el modelo del PDF:
  // se mantienen solo en memoria mientras el servidor está encendido.
  return {
    cuentas,
    productos,
    pedidos,
    resenas: [],
    mensajes: [],
    carritos: [],
    sesiones: [],
    verificaciones: [],
    restablecimientos: [],
  };
}

async function asegurarCatalogos(conn: PoolConnection, productos: Product[]): Promise<void> {
  await conn.execute(`INSERT INTO rol (id_rol,codigo_rol,nombre_rol) VALUES
    ('rol_cliente','customer','Cliente'),('rol_admin','admin','Administrador')
    ON DUPLICATE KEY UPDATE nombre_rol=VALUES(nombre_rol)`);
  await conn.execute(`INSERT INTO estado_pedido (id_estado,codigo_estado,nombre_estado) VALUES
    ('pending','pending','Pendiente'),('confirmed','confirmed','Confirmado'),
    ('shipped','shipped','Enviado'),('delivered','delivered','Entregado'),
    ('cancelled','cancelled','Cancelado')
    ON DUPLICATE KEY UPDATE nombre_estado=VALUES(nombre_estado)`);
  const categorias = new Set(productos.map((p) => String(p.category || 'Sin clasificar')));
  const marcas = new Set(productos.map((p) => String(p.brand || 'Sin marca')));
  for (const nombre of categorias) {
    await conn.execute(
      'INSERT INTO categoria (id_categoria,nombre_categoria) VALUES (?,?) ON DUPLICATE KEY UPDATE nombre_categoria=VALUES(nombre_categoria)',
      [`cat_${slug(nombre)}`, nombre],
    );
  }
  for (const nombre of marcas) {
    await conn.execute(
      'INSERT INTO marca (id_marca,nombre_marca) VALUES (?,?) ON DUPLICATE KEY UPDATE nombre_marca=VALUES(nombre_marca)',
      [`mar_${slug(nombre)}`, nombre],
    );
  }
}

export async function guardarEstado(estado: EstadoAplicacion): Promise<void> {
  const conn = await conexion.getConnection();
  try {
    await conn.beginTransaction();
    await asegurarCatalogos(conn, estado.productos);

    for (const cuenta of estado.cuentas) {
      const u = cuenta.user;
      const idRol = u.role === 'admin' ? 'rol_admin' : 'rol_cliente';
      const claveGuardada = cuenta.passwordSalt
        ? `${cuenta.passwordSalt}|${cuenta.passwordHash}`
        : cuenta.passwordHash;
      await conn.execute(
        `INSERT INTO usuario
          (id_usuario,id_rol,nombre,correo,clave_hash,documento,estado_cuenta,fecha_registro,ultimo_acceso)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE id_rol=VALUES(id_rol),nombre=VALUES(nombre),correo=VALUES(correo),
           clave_hash=VALUES(clave_hash),documento=VALUES(documento),
           estado_cuenta=VALUES(estado_cuenta),ultimo_acceso=VALUES(ultimo_acceso)`,
        [u.id, idRol, u.name, u.email.toLowerCase(), claveGuardada,
          u.document || null, u.accountStatus, fechaMysql(u.createdAt), fechaMysql(u.lastAccessAt || null)],
      );
    }

    for (const p of estado.productos) {
      const base = Math.round(Number(p.normalPrice ?? p.price) || 0);
      const descuento = p.promoType === 'percentage' ? Number(p.discountPercent) || 0 : 0;
      await conn.execute(
        `INSERT INTO producto
          (id_producto,id_categoria,nombre,descripcion,imagen,precio,precio_anterior,descuento,
           existencias,stock_minimo,estado_producto,fecha_registro,fecha_actualizacion)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE id_categoria=VALUES(id_categoria),
           nombre=VALUES(nombre),descripcion=VALUES(descripcion),imagen=VALUES(imagen),
           precio=VALUES(precio),precio_anterior=VALUES(precio_anterior),descuento=VALUES(descuento),
           existencias=VALUES(existencias),stock_minimo=VALUES(stock_minimo),estado_producto=VALUES(estado_producto),
           fecha_actualizacion=VALUES(fecha_actualizacion)`,
        [p.id, `cat_${slug(String(p.category || 'Sin clasificar'))}`,
          p.name, p.description || '', p.imageUrl || '', base, p.originalPrice ?? null, descuento,
          p.stock, p.stockMinimo || 0, p.active ? 1 : 0,
          fechaMysql(p.createdAt || null), fechaMysql(p.updatedAt || null)],
      );
    }

    for (const pedido of estado.pedidos) {
      const envio = pedido.shipping || {};
      await conn.execute(
        `INSERT INTO pedido
          (id_pedido,id_usuario,id_estado,numero_pedido,fecha_pedido,fecha_actualizacion,
           ciudad,direccion_casa,mensaje_contacto)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE id_usuario=VALUES(id_usuario),id_estado=VALUES(id_estado),
           numero_pedido=VALUES(numero_pedido),fecha_actualizacion=VALUES(fecha_actualizacion),
           ciudad=VALUES(ciudad),direccion_casa=VALUES(direccion_casa),mensaje_contacto=VALUES(mensaje_contacto)`,
        [pedido.id, pedido.userId, estadoId(pedido.status), pedido.id, fechaMysql(pedido.createdAt || pedido.date),
          fechaMysql(pedido.createdAt || pedido.date), envio.city || '', envio.address || '', envio.notes || ''],
      );
      for (const item of pedido.items) {
        if (!item.productId) continue;
        await conn.execute(
          `INSERT INTO detalle_pedido (id_pedido,id_producto,cantidad,precio_unitario,subtotal)
           VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE
           cantidad=VALUES(cantidad),precio_unitario=VALUES(precio_unitario),subtotal=VALUES(subtotal)`,
          [pedido.id, item.productId, item.quantity, item.price, item.quantity * item.price],
        );
      }
      await conn.execute(
        `INSERT INTO pago (id_pago,id_pedido,fecha_pago,valor_pago,metodo_pago,estado_pago,codigo_transaccion)
         VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE fecha_pago=VALUES(fecha_pago),valor_pago=VALUES(valor_pago),
         metodo_pago=VALUES(metodo_pago),estado_pago=VALUES(estado_pago),codigo_transaccion=VALUES(codigo_transaccion)`,
        [`pago_${pedido.id}`.slice(0, 100), pedido.id, fechaMysql(pedido.paidAt || (pedido.paymentStatus === 'Aprobado' ? pedido.createdAt || pedido.date : null)),
          pedido.total, pedido.paymentMethod || 'TARJETA', pedido.paymentStatus || 'Pendiente', pedido.transactionCode || null],
      );
    }

    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

export async function cerrarConexion(): Promise<void> {
  await conexion.end();
}