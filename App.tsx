import { useEffect, useMemo, useState } from 'react';
import type React from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { addProduct, authenticateUser, countUsers, createUser, findProduct, listProducts, migrateDbIfNeeded, Product, recordSale, User } from './src/db';
import { canManageProducts } from './src/permissions';
import { hashPin } from './src/security';

const money = (cents: number) => `${(cents / 100).toLocaleString()} UGX`;

function Setup({ onComplete }: { onComplete: () => void }) {
  const db = useSQLiteContext();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const submit = async () => {
    if (!name.trim() || pin.length < 4) return Alert.alert('Required', 'Enter a name and a PIN of at least 4 digits.');
    await createUser(db, name, await hashPin(pin), 'owner');
    await db.runAsync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', 'business_name', name.trim());
    onComplete();
  };
  return <Screen title="Set up your business">
    <Text style={styles.muted}>Create the owner account. Data stays on this device and works offline.</Text>
    <Field label="Owner name" value={name} onChangeText={setName} placeholder="Your name" />
    <Field label="PIN" value={pin} onChangeText={setPin} placeholder="4+ digits" secureTextEntry keyboardType="number-pad" />
    <Button title="Create owner account" onPress={submit} />
  </Screen>;
}

function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const db = useSQLiteContext();
  const [pin, setPin] = useState('');
  const submit = async () => {
    const user = await authenticateUser(db, await hashPin(pin));
    if (!user) return Alert.alert('Login failed', 'Incorrect PIN.');
    onLogin(user);
  };
  return <Screen title="Barcode Inventory">
    <Text style={styles.muted}>Sign in to manage products and process sales.</Text>
    <Field label="PIN" value={pin} onChangeText={setPin} placeholder="Enter PIN" secureTextEntry keyboardType="number-pad" />
    <Button title="Sign in" onPress={submit} />
  </Screen>;
}

function Home({ user, onLogout }: { user: User; onLogout: () => void }) {
  const db = useSQLiteContext();
  const [tab, setTab] = useState<'sale' | 'products'>('sale');
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<Array<{ product: Product; qty: number }>>([]);
  const [scannerMode, setScannerMode] = useState<'sale' | 'product' | null>(null);
  const [scannedProductBarcode, setScannedProductBarcode] = useState('');
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [barcode, setBarcode] = useState('');
  const refresh = async () => setProducts(await listProducts(db));
  useEffect(() => { refresh(); }, []);
  const addToCart = async (value: string) => {
    const product = await findProduct(db, value);
    if (!product) return Alert.alert('Not found', `No product matches barcode ${value}.`);
    setCart(current => {
      const existing = current.find(item => item.product.id === product.id);
      return existing ? current.map(item => item.product.id === product.id ? { ...item, qty: item.qty + 1 } : item) : [...current, { product, qty: 1 }];
    });
  };
  const total = useMemo(() => cart.reduce((sum, item) => sum + item.product.price_cents * item.qty, 0), [cart]);
  const completeSale = async () => {
    if (!cart.length) return;
    const result = await recordSale(db, user.id, cart, 0, 'cash');
    setCart([]);
    await refresh();
    Alert.alert('Sale complete', `Total: ${money(result.total)}`);
  };
  const scanBarcode = async (mode: 'sale' | 'product') => {
    if (!cameraPermission?.granted) {
      const permission = await requestCameraPermission();
      if (!permission.granted) return Alert.alert('Camera permission needed', 'Allow camera access to scan barcodes.');
    }
    setScannerMode(mode);
  };
  const handleScannedBarcode = (value: string) => {
    const mode = scannerMode;
    setScannerMode(null);
    if (mode === 'sale') void addToCart(value);
    if (mode === 'product') setScannedProductBarcode(value);
  };
  return <Screen title={`Welcome, ${user.name}`} right={<Pressable onPress={onLogout}><Text style={styles.link}>Log out</Text></Pressable>}>
    <View style={styles.tabs}><Button title="New sale" onPress={() => setTab('sale')} secondary={tab !== 'sale'} /><Button title="Products" onPress={() => setTab('products')} secondary={tab !== 'products'} /></View>
    {scannerMode ? <View style={styles.scanner}><CameraView onBarcodeScanned={({ data }) => handleScannedBarcode(data)} barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'code128', 'code39', 'upc_a', 'upc_e'] }} /><Button title="Close scanner" onPress={() => setScannerMode(null)} secondary /></View> : null}
    {tab === 'sale' ? <>
      <Button title="Scan barcode for sale" onPress={() => scanBarcode('sale')} />
      <Field label="Manual barcode" value={barcode} onChangeText={setBarcode} placeholder="Type barcode" />
      <Button title="Add barcode" onPress={() => { addToCart(barcode); setBarcode(''); }} secondary />
      <Text style={styles.sectionTitle}>Cart</Text>
      <FlatList data={cart} keyExtractor={item => String(item.product.id)} ListEmptyComponent={<Text style={styles.muted}>Scan a product to start a sale.</Text>} renderItem={({ item }) => <View style={styles.row}><Text style={styles.rowTitle}>{item.product.name} x {item.qty}</Text><Text>{money(item.product.price_cents * item.qty)}</Text></View>} />
      <Text style={styles.total}>Total: {money(total)}</Text>
      <Button title="Complete cash sale" onPress={completeSale} />
    </> : <Products products={products} user={user} onSaved={refresh} onScanBarcode={() => scanBarcode('product')} scannedBarcode={scannedProductBarcode} />}
  </Screen>;
}

function Products({ products, user, onSaved, onScanBarcode, scannedBarcode }: { products: Product[]; user: User; onSaved: () => void; onScanBarcode: () => void; scannedBarcode: string }) {
  const db = useSQLiteContext();
  const [name, setName] = useState(''); const [barcode, setBarcode] = useState(''); const [price, setPrice] = useState(''); const [stock, setStock] = useState(''); const [tax, setTax] = useState('0');
  useEffect(() => { if (scannedBarcode) setBarcode(scannedBarcode); }, [scannedBarcode]);
  if (!canManageProducts(user.role)) return <Text style={styles.muted}>Your staff role can sell and scan products but cannot manage prices.</Text>;
  const save = async () => {
    if (!name || !barcode || !price) return Alert.alert('Required', 'Name, barcode, and price are required.');
    await addProduct(db, { name, barcode, price_cents: Math.round(Number(price) * 100), tax_rate: Number(tax) || 0, stock_qty: Number(stock) || 0 }, user.id);
    setName(''); setBarcode(''); setPrice(''); setStock(''); setTax('0'); onSaved();
  };
  return <><Text style={styles.sectionTitle}>Add product</Text><Field label="Name" value={name} onChangeText={setName} placeholder="Product name" /><Field label="Barcode" value={barcode} onChangeText={setBarcode} placeholder="10001" keyboardType="number-pad" /><Button title="Scan product barcode" onPress={onScanBarcode} secondary /><Field label="Price (UGX)" value={price} onChangeText={setPrice} placeholder="2000" keyboardType="decimal-pad" /><Field label="Tax rate (%)" value={tax} onChangeText={setTax} placeholder="0" keyboardType="decimal-pad" /><Field label="Stock quantity" value={stock} onChangeText={setStock} placeholder="0" keyboardType="number-pad" /><Button title="Save product" onPress={save} /><Text style={styles.sectionTitle}>Inventory</Text><FlatList data={products} keyExtractor={item => String(item.id)} renderItem={({ item }) => <View style={styles.row}><View><Text style={styles.rowTitle}>{item.name}</Text><Text style={styles.muted}>{item.barcode} · {item.stock_qty} in stock</Text></View><Text>{money(item.price_cents)}</Text></View>} /></>;
}

function AppContent() {
  const db = useSQLiteContext();
  const [ready, setReady] = useState(false); const [user, setUser] = useState<User | null>(null);
  useEffect(() => { countUsers(db).then(count => setReady(count > 0)); }, [db]);
  if (!ready) return <Setup onComplete={() => setReady(true)} />;
  return user ? <Home user={user} onLogout={() => setUser(null)} /> : <Login onLogin={setUser} />;
}

export default function App() {
  return <SafeAreaProvider><SQLiteProvider databaseName="business.db" onInit={migrateDbIfNeeded}><AppContent /></SQLiteProvider></SafeAreaProvider>;
}

function Screen({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) { return <SafeAreaView style={styles.safe}><View style={styles.container}><View style={styles.header}><Text style={styles.title}>{title}</Text>{right}</View>{children}</View></SafeAreaView>; }
function Field(props: React.ComponentProps<typeof TextInput> & { label: string }) { const { label, ...input } = props; return <View style={styles.field}><Text style={styles.label}>{label}</Text><TextInput {...input} style={styles.input} /></View>; }
function Button({ title, onPress, secondary = false }: { title: string; onPress: () => void; secondary?: boolean }) { return <Pressable onPress={onPress} style={[styles.button, secondary && styles.secondaryButton]}><Text style={[styles.buttonText, secondary && styles.secondaryButtonText]}>{title}</Text></Pressable>; }

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f7f8fc' }, container: { flex: 1, padding: 20 }, header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }, title: { fontSize: 26, fontWeight: '800', color: '#111827' }, muted: { color: '#667085', marginBottom: 16, lineHeight: 21 }, field: { marginBottom: 14 }, label: { fontWeight: '700', marginBottom: 6, color: '#344054' }, input: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#d0d5dd', borderRadius: 10, padding: 12, fontSize: 16 }, button: { backgroundColor: '#8b5e3c', borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 12 }, buttonText: { color: '#fff', fontWeight: '700', fontSize: 16 }, secondaryButton: { backgroundColor: '#f3e8dc' }, secondaryButtonText: { color: '#704521' }, link: { color: '#704521', fontWeight: '700' }, tabs: { flexDirection: 'row', gap: 8 }, sectionTitle: { fontSize: 19, fontWeight: '800', marginVertical: 16, color: '#111827' }, row: { backgroundColor: '#fff', padding: 14, borderRadius: 10, marginBottom: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, rowTitle: { fontWeight: '700', color: '#1d2939' }, total: { fontSize: 22, fontWeight: '800', textAlign: 'right', marginVertical: 14 }, scanner: { height: 260, overflow: 'hidden', borderRadius: 12, marginBottom: 12 },
});
