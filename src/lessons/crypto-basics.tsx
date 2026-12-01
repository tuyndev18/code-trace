import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Tool = 'hash' | 'hmac' | 'aes' | 'sign';
type Attack = 'tamper' | 'nonce' | 'timing' | 'none';
type Pos = 'L' | 'M' | 'R';

interface Line {
  t: string;
  tone?: Tone;
}
interface Chip {
  t: string;
  tone: Tone;
}
interface Bar {
  label: string;
  v: number;
  text: string;
  hl?: boolean;
}
interface S {
  pkt: { layers: { text: string; tone: Tone }[]; at: Pos; bad?: boolean } | null;
  keys: { L: Chip[]; R: Chip[]; X: Chip[] };
  xOn: boolean;
  card: { title: string; tone: Tone; lines: Line[] } | null;
  side: { title: string; tone: Tone; lines: Line[]; bars?: Bar[] } | null;
  verdict: { text: string; tone: Tone } | null;
  checks: { t: string; ok: boolean }[];
}

const TOOLS: Tool[] = ['hash', 'hmac', 'aes', 'sign'];
const ATTACKS: Attack[] = ['tamper', 'nonce', 'timing', 'none'];

const TOOL_LABEL: Record<Tool, string> = {
  hash: 'Hash SHA-256',
  hmac: 'HMAC-SHA256',
  aes: 'AES-256-GCM',
  sign: 'Chữ ký số ES256',
};
const ATTACK_LABEL: Record<Attack, string> = {
  tamper: 'sửa nội dung',
  nonce: 'nonce / tính tất định',
  timing: 'đo thời gian so sánh',
  none: 'không tấn công',
};

const ACT: Record<Tool, { L: [string, string]; R: [string, string]; X: [string, string]; ch: string }> = {
  hash: {
    L: ['Release server', 'phát hành shop-api v2.3'],
    R: ['Máy deploy', 'tải về rồi kiểm'],
    X: ['Mirror bị chiếm', 'kẻ đứng giữa đường'],
    ch: 'kênh: CDN / mirror của bên thứ ba',
  },
  hmac: {
    L: ['PayGate', 'gửi webhook thanh toán'],
    R: ['shop API', 'POST /webhooks/paygate'],
    X: ['Kẻ giữa đường', 'ai cũng gọi được URL'],
    ch: 'kênh: Internet → endpoint công khai',
  },
  aes: {
    L: ['API ghi', 'lưu CCCD khi eKYC'],
    R: ['API đọc', 'GET /customers/42'],
    X: ['Người có quyền DB', 'dump, backup, DBA'],
    ch: 'kênh: Postgres, cột customers.cccd_enc (bytea)',
  },
  sign: {
    L: ['auth-server', 'phát JWT khi đăng nhập'],
    R: ['orders-service', 'kiểm JWT mỗi request'],
    X: ['Kẻ tấn công', 'có token của chính hắn'],
    ch: 'kênh: Authorization: Bearer <JWT>',
  },
};

/* Giá trị THẬT, tính bằng node:crypto (khoá và nonce cố định để minh hoạ). */
const BODY = '{"order":"A17","amount":150000}';
const BODY_BAD = '{"order":"A17","amount":950000}';
const H_BODY = '6529daac6053036ffc655477a33ef895380238565ab1c2394f01f1bf0f0dcccc';
const H_BODY_BAD = '3ae53df383659222a02053f986b0ded25c2649bd0e1cbfb5ca7864adedb89d38';
const H_REL = '2cd06df45a7b4b24332ccab8159dd9b26291bb9fe09d72473dbddde6c8538b65';
const H_REL_BAD = '7012940ce70c1e99ce2dca53f69c189445af4c2bd83b07ac1f9caf14ff64a718';
const H_CCCD = '4adef45d138ae25fde70e4f2f63005c3a1e901d4fa38558e99f76adef3dfbe8a';
const TS = '1796007600';
const MAC = 'e952d729cdad0e43f565773db740df6b53377f51fd7e82058a496a6aa5cc67cf';
const MAC_BAD = '8028fee487af99c079ff52a91668d4a76125de14f7bd35e9b28388f51b489807';
const SHA_BAD = '7f1e1cafcac9db3705dc22b45189d2ba96df8d1300eb922ba972db704916860a';
const NONCE = 'a1b2c3d4e5f60718293a4b5c';
const CCCD = '079203012345';
const CCCD_X = '001198004321';
const CT1 = 'bddb9a6b324725b919ffeae8';
const TAG1 = '11d374b597a82a9b182cd9906c7a32f9';
const CT1_FLIP = 'bddb9a6b324725b919ffeae4';
const CT2_SAME = 'bddc92683b4c25b81fffecec';
const CT_XOR = '00070803090b000106000604';
const JWT_H = 'eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6ImsxIn0';
const JWT_P = 'eyJzdWIiOiI0MiIsInJvbGUiOiJ1c2VyIiwiZXhwIjoxNzk2MDA4NTAwfQ';
const JWT_P_BAD = 'eyJzdWIiOiI0MiIsInJvbGUiOiJhZG1pbiIsImV4cCI6MTc5NjAwODUwMH0';
const JWT_S = '2BItT3viJxyZLJGQqSnQYamub0s5_R3C3wljCAYer1bPE5EAfmb7Zj662W7R-lpjFhNAXo_WeQF50LPXsYc0yg';
const PUB_X = 'YpaCdA17fEFp80sVSezR557DzsLTu-o3E4k-Nh38Nyk';
const ECB_A = '734ffb6f966691a2f6e67e70deee3451';
const ECB_C = '73c013e5cede95c65969883eb1aff85c';
const GCM_A = 'fe98c22d770728fb5ebfaeb8a9a8fcac';
const GCM_B = 'f8d312895f65f15fb6ed1a446f44a21c';

const cut = (h: string, n = 8) => h.slice(0, n) + '…';

/* ---------------- Code ---------------- */

const HASHMAC: CodeFile['variants'] = {
  go: {
    file: 'hashmac.go',
    source: `// hashmac.go: hash, HMAC cho webhook, so sánh hằng thời gian, token ngẫu nhiên
func Checksum(data []byte) string { «hash»
	sum := sha256.Sum256(data) // 32 byte; ai có data cũng tính lại được «hash»
	return hex.EncodeToString(sum[:]) «hash»
}

var secret = []byte(os.Getenv("PAYGATE_WEBHOOK_SECRET")) // 32 byte, chỉ 2 bên biết «secret»

func Sign(ts string, body []byte) string { «mac»
	m := hmac.New(sha256.New, secret) «mac»
	m.Write([]byte(ts + ".")); m.Write(body) // ký cả timestamp «mac»
	return hex.EncodeToString(m.Sum(nil)) «mac»
}

func Verify(ts string, body []byte, got string) bool {
	t, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || time.Since(time.Unix(t, 0)).Abs() > 5*time.Minute { return false } // chống phát lại «fresh»
	want := Sign(ts, body) «remac»
	// return want == got   ❌ dừng ở ký tự sai đầu tiên → lộ thời gian «badeq»
	return hmac.Equal([]byte(want), []byte(got)) // ✓ thời gian không phụ thuộc chỗ sai «cteq»
}

func NewToken() string { «rand»
	b := make([]byte, 32); rand.Read(b) // crypto/rand: CSPRNG, 256 bit «rand»
	return base64.RawURLEncoding.EncodeToString(b) «rand»
}
`,
  },
  node: {
    file: 'hashmac.ts',
    source: `// hashmac.ts: hash, HMAC cho webhook, so sánh hằng thời gian, token ngẫu nhiên
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const checksum = (data: Buffer) => «hash»
  createHash("sha256").update(data).digest("hex"); // ai có data cũng tính lại được «hash»

const secret = Buffer.from(process.env.PAYGATE_WEBHOOK_SECRET!, "base64"); // 32 byte, chỉ 2 bên biết «secret»

export function sign(ts: string, body: Buffer): string { «mac»
  return createHmac("sha256", secret) «mac»
    .update(\`\${ts}.\`).update(body) // ký cả timestamp «mac»
    .digest("hex"); «mac»
}

export function verify(ts: string, body: Buffer, got: string): boolean {
  if (!(Math.abs(Date.now() / 1000 - Number(ts)) <= 300)) return false; // chống phát lại «fresh»
  const want = Buffer.from(sign(ts, body)); «remac»
  // return want.toString() === got;   ❌ dừng ở ký tự sai đầu tiên → lộ thời gian «badeq»
  const g = Buffer.from(got); «cteq»
  return g.length === want.length && timingSafeEqual(want, g); // ✓ (khác độ dài thì timingSafeEqual ném lỗi) «cteq»
}

export const newToken = () => randomBytes(32).toString("base64url"); // CSPRNG, 256 bit «rand»
`,
  },
  java: {
    file: 'HashMac.java',
    source: `// HashMac.java: hash, HMAC cho webhook, so sánh hằng thời gian, token ngẫu nhiên
class HashMac {
  static String checksum(byte[] data) throws GeneralSecurityException { «hash»
    byte[] sum = MessageDigest.getInstance("SHA-256").digest(data); // ai có data cũng tính lại được «hash»
    return HexFormat.of().formatHex(sum); «hash»
  }

  static final byte[] SECRET = Base64.getDecoder().decode(System.getenv("PAYGATE_WEBHOOK_SECRET")); // chỉ 2 bên biết «secret»

  static String sign(String ts, byte[] body) throws GeneralSecurityException { «mac»
    Mac mac = Mac.getInstance("HmacSHA256"); «mac»
    mac.init(new SecretKeySpec(SECRET, "HmacSHA256")); «mac»
    mac.update((ts + ".").getBytes(UTF_8)); // ký cả timestamp «mac»
    return HexFormat.of().formatHex(mac.doFinal(body)); «mac»
  }

  static boolean verify(String ts, byte[] body, String got) throws GeneralSecurityException {
    if (Math.abs(Instant.now().getEpochSecond() - Long.parseLong(ts)) > 300) return false; // chống phát lại «fresh»
    String want = sign(ts, body); «remac»
    // return want.equals(got);   ❌ dừng ở ký tự sai đầu tiên → lộ thời gian «badeq»
    return MessageDigest.isEqual(want.getBytes(UTF_8), got.getBytes(UTF_8)); // ✓ hằng thời gian «cteq»
  }

  static final SecureRandom RNG = new SecureRandom(); // CSPRNG «rand»
  static String newToken() { «rand»
    byte[] b = new byte[32]; RNG.nextBytes(b); // 256 bit «rand»
    return Base64.getUrlEncoder().withoutPadding().encodeToString(b); «rand»
  }
}
`,
  },
  csharp: {
    file: 'HashMac.cs',
    source: `// HashMac.cs: hash, HMAC cho webhook, so sánh hằng thời gian, token ngẫu nhiên
static class HashMac
{
    public static string Checksum(byte[] data) => «hash»
        Convert.ToHexStringLower(SHA256.HashData(data)); // ai có data cũng tính lại được «hash»

    static readonly byte[] Secret = Convert.FromBase64String(Environment.GetEnvironmentVariable("PAYGATE_WEBHOOK_SECRET")!); «secret»

    public static string Sign(string ts, byte[] body) => «mac»
        Convert.ToHexStringLower(HMACSHA256.HashData(Secret, [.. Encoding.UTF8.GetBytes(ts + "."), .. body])); // ký cả timestamp «mac»

    public static bool Verify(string ts, byte[] body, string got)
    {
        if (!long.TryParse(ts, out var t) || Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - t) > 300) return false; // chống phát lại «fresh»
        var want = Sign(ts, body); «remac»
        // return want == got;   ❌ dừng ở ký tự sai đầu tiên → lộ thời gian «badeq»
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(want), Encoding.ASCII.GetBytes(got)); // ✓ «cteq»
    }

    public static string NewToken() => «rand»
        Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32)); // CSPRNG, 256 bit «rand»
}
`,
  },
  rust: {
    file: 'hashmac.rs',
    source: `// hashmac.rs: hash, HMAC cho webhook, so sánh hằng thời gian, token ngẫu nhiên (crate ring)
use ring::{digest, hmac, rand::{SecureRandom, SystemRandom}};

pub fn checksum(data: &[u8]) -> String { «hash»
    hex::encode(digest::digest(&digest::SHA256, data)) // ai có data cũng tính lại được «hash»
}

static KEY: LazyLock<hmac::Key> = LazyLock::new(|| hmac::Key::new(hmac::HMAC_SHA256, «secret»
    &STANDARD.decode(env::var("PAYGATE_WEBHOOK_SECRET").unwrap()).unwrap())); // chỉ 2 bên biết «secret»

pub fn sign(ts: &str, body: &[u8]) -> String { «mac»
    let mut ctx = hmac::Context::with_key(&KEY); «mac»
    ctx.update(format!("{ts}.").as_bytes()); ctx.update(body); // ký cả timestamp «mac»
    hex::encode(ctx.sign()) «mac»
}

pub fn verify(ts: &str, body: &[u8], got: &str) -> bool {
    let Ok(t) = ts.parse::<i64>() else { return false };
    if (now_unix() - t).abs() > 300 { return false; } // chống phát lại «fresh»
    let Ok(tag) = hex::decode(got) else { return false };
    // sign(ts, body) == got   ❌ dừng ở ký tự sai đầu tiên → lộ thời gian «badeq»
    let msg = [format!("{ts}.").as_bytes(), body].concat(); «remac»
    hmac::verify(&KEY, &msg, &tag).is_ok() // ✓ ring tự tính lại và so hằng thời gian «remac,cteq»
}

pub fn new_token() -> String { «rand»
    let mut b = [0u8; 32]; SystemRandom::new().fill(&mut b).unwrap(); // CSPRNG, 256 bit «rand»
    URL_SAFE_NO_PAD.encode(b) «rand»
}
`,
  },
};

const SEAL: CodeFile['variants'] = {
  go: {
    file: 'seal.go',
    source: `// seal.go: mã hoá cột nhạy cảm bằng AES-256-GCM (envelope encryption qua KMS)
var dek = kms.MustDecrypt(ctx, os.Getenv("WRAPPED_DEK_V3")) // KMS giữ KEK; app chỉ giữ DEK 32 byte trong RAM «key»
const keyVersion = 3 «key»

func Seal(plain []byte, customerID int64) ([]byte, error) { «seal»
	block, _ := aes.NewCipher(dek) // khoá 32 byte → AES-256 «seal»
	gcm, _ := cipher.NewGCM(block) «seal»
	nonce := make([]byte, gcm.NonceSize()) // 12 byte = 96 bit «nonce»
	if _, err := rand.Read(nonce); err != nil { return nil, err } // MỚI cho từng lần mã hoá «nonce»
	aad := []byte(fmt.Sprintf("customer:%d", customerID)) // gắn bản mã với đúng dòng «aad»
	return gcm.Seal(nonce, nonce, plain, aad), nil // nonce ‖ ciphertext ‖ tag 16 byte «seal»
}

func Open(blob []byte, customerID int64) ([]byte, error) { «open»
	block, _ := aes.NewCipher(dek); gcm, _ := cipher.NewGCM(block) «open»
	if len(blob) < 12+16 { return nil, errors.New("blob quá ngắn") }
	aad := []byte(fmt.Sprintf("customer:%d", customerID)) «aad»
	return gcm.Open(nil, blob[:12], blob[12:], aad) // tag sai / aad sai → lỗi, không có bản rõ «open»
}

func SaveCCCD(ctx context.Context, id int64, cccd string) error { «store»
	blob, err := Seal([]byte(cccd), id); if err != nil { return err } «store»
	_, err = db.Exec(ctx, "UPDATE customers SET cccd_enc = $1, key_version = $2 WHERE id = $3", blob, keyVersion, id) «store»
	return err
}
`,
  },
  node: {
    file: 'seal.ts',
    source: `// seal.ts: mã hoá cột nhạy cảm bằng AES-256-GCM (envelope encryption qua KMS)
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const dek = await kms.decrypt(process.env.WRAPPED_DEK_V3!); // KMS giữ KEK; app chỉ giữ DEK 32 byte trong RAM «key»
const KEY_VERSION = 3; «key»

export function seal(plain: string, customerId: number): Buffer { «seal»
  const nonce = randomBytes(12); // 96 bit, MỚI cho từng lần mã hoá «nonce»
  const c = createCipheriv("aes-256-gcm", dek, nonce); «seal»
  c.setAAD(Buffer.from(\`customer:\${customerId}\`)); // gắn bản mã với đúng dòng «aad»
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]); «seal»
  return Buffer.concat([nonce, ct, c.getAuthTag()]); // nonce ‖ ciphertext ‖ tag 16 byte «seal»
}

export function open(blob: Buffer, customerId: number): string { «open»
  const d = createDecipheriv("aes-256-gcm", dek, blob.subarray(0, 12)); «open»
  d.setAAD(Buffer.from(\`customer:\${customerId}\`)); «aad»
  d.setAuthTag(blob.subarray(blob.length - 16)); «open»
  return Buffer.concat([d.update(blob.subarray(12, -16)), d.final()]).toString("utf8"); // final() ném lỗi nếu tag sai «open»
}

export async function saveCccd(id: number, cccd: string) { «store»
  await db.query("UPDATE customers SET cccd_enc = $1, key_version = $2 WHERE id = $3", [seal(cccd, id), KEY_VERSION, id]); «store»
}
`,
  },
  java: {
    file: 'Seal.java',
    source: `// Seal.java: mã hoá cột nhạy cảm bằng AES-256-GCM (envelope encryption qua KMS)
@Component
class Seal {
  final SecretKey dek = new SecretKeySpec(kms.decrypt(System.getenv("WRAPPED_DEK_V3")), "AES"); // KMS giữ KEK, app giữ DEK «key»
  static final int KEY_VERSION = 3; «key»
  final SecureRandom rng = new SecureRandom();

  byte[] seal(String plain, long customerId) throws GeneralSecurityException { «seal»
    byte[] nonce = new byte[12]; rng.nextBytes(nonce); // 96 bit, MỚI cho từng lần mã hoá «nonce»
    Cipher c = Cipher.getInstance("AES/GCM/NoPadding"); // KHÔNG dùng "AES" trơn (mặc định là ECB) «seal»
    c.init(Cipher.ENCRYPT_MODE, dek, new GCMParameterSpec(128, nonce)); // tag 128 bit «seal»
    c.updateAAD(("customer:" + customerId).getBytes(UTF_8)); // gắn bản mã với đúng dòng «aad»
    byte[] ct = c.doFinal(plain.getBytes(UTF_8)); // ciphertext ‖ tag «seal»
    return ByteBuffer.allocate(12 + ct.length).put(nonce).put(ct).array(); «seal»
  }

  String open(byte[] blob, long customerId) throws GeneralSecurityException { «open»
    Cipher c = Cipher.getInstance("AES/GCM/NoPadding"); «open»
    c.init(Cipher.DECRYPT_MODE, dek, new GCMParameterSpec(128, blob, 0, 12)); «open»
    c.updateAAD(("customer:" + customerId).getBytes(UTF_8)); «aad»
    return new String(c.doFinal(blob, 12, blob.length - 12), UTF_8); // tag sai → AEADBadTagException «open»
  }

  void saveCccd(long id, String cccd) throws GeneralSecurityException { «store»
    jdbc.update("UPDATE customers SET cccd_enc = ?, key_version = ? WHERE id = ?", seal(cccd, id), KEY_VERSION, id); «store»
  }
}
`,
  },
  csharp: {
    file: 'Seal.cs',
    source: `// Seal.cs: mã hoá cột nhạy cảm bằng AES-256-GCM (envelope encryption qua KMS)
var dek = await kms.DecryptAsync(Environment.GetEnvironmentVariable("WRAPPED_DEK_V3")!); // KMS giữ KEK, app giữ DEK «key»
const int KeyVersion = 3; «key»

byte[] Seal(string plain, long customerId) { «seal»
    var nonce = RandomNumberGenerator.GetBytes(12); // 96 bit, MỚI cho từng lần mã hoá «nonce»
    var pt = Encoding.UTF8.GetBytes(plain); «seal»
    var ct = new byte[pt.Length]; var tag = new byte[16]; «seal»
    using var gcm = new AesGcm(dek, tagSizeInBytes: 16); «seal»
    gcm.Encrypt(nonce, pt, ct, tag, Encoding.UTF8.GetBytes($"customer:{customerId}")); // AAD gắn với đúng dòng «aad,seal»
    return [.. nonce, .. ct, .. tag]; // nonce ‖ ciphertext ‖ tag «seal»
}

string Open(byte[] blob, long customerId) { «open»
    var ct = blob[12..^16]; var pt = new byte[ct.Length]; «open»
    using var gcm = new AesGcm(dek, tagSizeInBytes: 16); «open»
    gcm.Decrypt(blob[..12], ct, blob[^16..], pt, Encoding.UTF8.GetBytes($"customer:{customerId}")); // tag sai → AuthenticationTagMismatchException «aad,open»
    return Encoding.UTF8.GetString(pt); «open»
}

async Task SaveCccd(NpgsqlConnection db, long id, string cccd) => «store»
    await db.ExecuteAsync("UPDATE customers SET cccd_enc = @blob, key_version = @v WHERE id = @id", new { blob = Seal(cccd, id), v = KeyVersion, id }); «store»
`,
  },
  rust: {
    file: 'seal.rs',
    source: `// seal.rs: mã hoá cột nhạy cảm bằng AES-256-GCM (crate ring, envelope encryption qua KMS)
use ring::{aead::{self, Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM}, rand::{SecureRandom, SystemRandom}};

static DEK: LazyLock<LessSafeKey> = LazyLock::new(|| { // KMS giữ KEK, app giữ DEK 32 byte trong RAM «key»
    LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &kms_decrypt("WRAPPED_DEK_V3")).unwrap()) «key»
});
const KEY_VERSION: i32 = 3; «key»

pub fn seal(plain: &str, customer_id: i64) -> Vec<u8> { «seal»
    let mut nonce = [0u8; 12]; SystemRandom::new().fill(&mut nonce).unwrap(); // 96 bit, MỚI mỗi lần «nonce»
    let mut buf = plain.as_bytes().to_vec(); «seal»
    let aad = format!("customer:{customer_id}"); // gắn bản mã với đúng dòng «aad»
    DEK.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(aad.as_bytes()), &mut buf).unwrap(); «seal»
    [nonce.as_slice(), &buf].concat() // nonce ‖ ciphertext ‖ tag 16 byte «seal»
}

pub fn open(blob: &[u8], customer_id: i64) -> Result<String, aead::Unspecified> { «open»
    if blob.len() < 12 + 16 { return Err(aead::Unspecified); }
    let nonce = Nonce::try_assume_unique_for_key(&blob[..12])?; «open»
    let mut buf = blob[12..].to_vec(); «open»
    let aad = format!("customer:{customer_id}"); «aad»
    let pt = DEK.open_in_place(nonce, Aad::from(aad.as_bytes()), &mut buf)?; // tag sai → Err «open»
    Ok(String::from_utf8_lossy(pt).into_owned()) «open»
}

pub async fn save_cccd(db: &PgPool, id: i64, cccd: &str) -> sqlx::Result<()> { «store»
    sqlx::query("UPDATE customers SET cccd_enc = $1, key_version = $2 WHERE id = $3") «store»
        .bind(seal(cccd, id)).bind(KEY_VERSION).bind(id).execute(db).await?; «store»
    Ok(())
}
`,
  },
};

const SIGN: CodeFile['variants'] = {
  go: {
    file: 'jwt_es256.go',
    source: `// jwt_es256.go: auth-server ký JWT bằng ECDSA P-256 (ES256), service khác kiểm bằng public key
// (thực tế dùng thư viện JWT như golang-jwt với WithValidMethods; đây là phần lõi để thấy rõ)
var priv = loadKeyFromKMS("jwt-signing-k1") // *ecdsa.PrivateKey: chỉ auth-server có «keys»
var pub = &priv.PublicKey                    // công bố ở /.well-known/jwks.json «keys»

func SignES256(signingInput string) (string, error) { «sign»
	h := sha256.Sum256([]byte(signingInput)) // signingInput = header.payload (base64url) «sign»
	r, s, err := ecdsa.Sign(rand.Reader, priv, h[:]) // nonce k: thư viện tự lo «sign»
	if err != nil { return "", err }
	sig := append(r.FillBytes(make([]byte, 32)), s.FillBytes(make([]byte, 32))...) // r ‖ s = 64 byte «sign»
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(sig), nil «sign»
}

func VerifyES256(token string, pub *ecdsa.PublicKey) (map[string]any, error) { «verify»
	p := strings.Split(token, ".")
	if len(p) != 3 { return nil, errBadToken }
	var hdr struct{ Alg string \`json:"alg"\` }
	if err := json.Unmarshal(b64(p[0]), &hdr); err != nil || hdr.Alg != "ES256" { return nil, errBadAlg } // ghim thuật toán, không tin header «pin»
	sig := b64(p[2]); if len(sig) != 64 { return nil, errBadSig } «verify»
	h := sha256.Sum256([]byte(p[0] + "." + p[1])) «verify»
	if !ecdsa.Verify(pub, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) { return nil, errBadSig } // chỉ cần public key «verify»
	return claims(p[1]) // rồi mới kiểm exp, iss, aud «verify»
}
`,
  },
  node: {
    file: 'jwt-es256.ts',
    source: `// jwt-es256.ts: auth-server ký JWT bằng ECDSA P-256 (ES256), service khác kiểm bằng public key
// (thực tế dùng thư viện "jose" với algorithms: ["ES256"]; đây là phần lõi để thấy rõ)
import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";
const privateKey: KeyObject = await loadKeyFromKms("jwt-signing-k1"); // chỉ auth-server có «keys»
const publicKey = createPublicKey(privateKey); // .export({ format: "jwk" }) → /.well-known/jwks.json «keys»

export function signES256(signingInput: string): string { «sign»
  const sig = sign("sha256", Buffer.from(signingInput), { key: privateKey, dsaEncoding: "ieee-p1363" }); // r ‖ s = 64 byte; k do OpenSSL lo «sign»
  return \`\${signingInput}.\${sig.toString("base64url")}\`; «sign»
}

export function verifyES256(token: string, pub: KeyObject = publicKey) { «verify»
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("bad_token");
  const { alg } = JSON.parse(Buffer.from(h, "base64url").toString());
  if (alg !== "ES256") throw new Error("bad_alg"); // ghim thuật toán, không tin header «pin»
  const ok = verify("sha256", Buffer.from(\`\${h}.\${p}\`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")); «verify»
  if (!ok) throw new Error("bad_signature"); // chỉ cần public key «verify»
  return JSON.parse(Buffer.from(p, "base64url").toString()); // rồi mới kiểm exp, iss, aud «verify»
}
`,
  },
  java: {
    file: 'JwtEs256.java',
    source: `// JwtEs256.java: auth-server ký JWT bằng ECDSA P-256 (ES256), service khác kiểm bằng public key
// (thực tế dùng Nimbus JOSE / Spring Security NimbusJwtDecoder; đây là phần lõi để thấy rõ)
class JwtEs256 {
  final PrivateKey priv = kms.loadEcPrivateKey("jwt-signing-k1"); // chỉ auth-server có «keys»
  final PublicKey pub = kms.loadEcPublicKey("jwt-signing-k1");    // công bố ở /.well-known/jwks.json «keys»

  String sign(String signingInput) throws GeneralSecurityException { «sign»
    Signature s = Signature.getInstance("SHA256withECDSAinP1363Format"); // r ‖ s = 64 byte «sign»
    s.initSign(priv); s.update(signingInput.getBytes(US_ASCII)); // nonce k do SunEC lo «sign»
    return signingInput + "." + Base64.getUrlEncoder().withoutPadding().encodeToString(s.sign()); «sign»
  }

  Map<String, Object> verify(String token) throws Exception { «verify»
    String[] p = token.split("\\\\.");
    if (p.length != 3) throw new JwtException("bad_token");
    Map<?, ?> hdr = json.readValue(Base64.getUrlDecoder().decode(p[0]), Map.class);
    if (!"ES256".equals(hdr.get("alg"))) throw new JwtException("bad_alg"); // ghim thuật toán, không tin header «pin»
    Signature s = Signature.getInstance("SHA256withECDSAinP1363Format"); «verify»
    s.initVerify(pub); s.update((p[0] + "." + p[1]).getBytes(US_ASCII)); «verify»
    if (!s.verify(Base64.getUrlDecoder().decode(p[2]))) throw new JwtException("bad_signature"); // chỉ cần public key «verify»
    return json.readValue(Base64.getUrlDecoder().decode(p[1]), Map.class); // rồi mới kiểm exp, iss, aud «verify»
  }
}
`,
  },
  csharp: {
    file: 'JwtEs256.cs',
    source: `// JwtEs256.cs: auth-server ký JWT bằng ECDSA P-256 (ES256), service khác kiểm bằng public key
// (thực tế dùng Microsoft.IdentityModel.JsonWebTokens với ValidAlgorithms = ["ES256"]; đây là phần lõi)
using var priv = await kms.LoadEcdsaAsync("jwt-signing-k1"); // ECDsa P-256: chỉ auth-server có «keys»
var jwk = priv.ExportParameters(includePrivateParameters: false); // Q.X, Q.Y → /.well-known/jwks.json «keys»

string SignES256(string signingInput) { «sign»
    var sig = priv.SignData(Encoding.ASCII.GetBytes(signingInput), HashAlgorithmName.SHA256); // P1363: r ‖ s = 64 byte «sign»
    return signingInput + "." + Base64Url.EncodeToString(sig); «sign»
}

JsonElement VerifyES256(string token, ECDsa pub) { «verify»
    var p = token.Split('.');
    if (p.Length != 3) throw new SecurityTokenException("bad_token");
    var alg = JsonDocument.Parse(Base64Url.DecodeFromChars(p[0])).RootElement.GetProperty("alg").GetString();
    if (alg != "ES256") throw new SecurityTokenException("bad_alg"); // ghim thuật toán, không tin header «pin»
    var ok = pub.VerifyData(Encoding.ASCII.GetBytes(p[0] + "." + p[1]), Base64Url.DecodeFromChars(p[2]), HashAlgorithmName.SHA256); «verify»
    if (!ok) throw new SecurityTokenException("bad_signature"); // chỉ cần public key «verify»
    return JsonDocument.Parse(Base64Url.DecodeFromChars(p[1])).RootElement; // rồi mới kiểm exp, iss, aud «verify»
}
`,
  },
  rust: {
    file: 'jwt_es256.rs',
    source: `// jwt_es256.rs: auth-server ký JWT bằng ECDSA P-256 (ES256), service khác kiểm bằng public key (crate ring)
use ring::signature::{EcdsaKeyPair, KeyPair, UnparsedPublicKey, ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING};

static KEYS: LazyLock<EcdsaKeyPair> = LazyLock::new(|| { // PKCS#8 nạp từ KMS: chỉ auth-server có «keys»
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &load_pkcs8("jwt-signing-k1"), &SystemRandom::new()).unwrap() «keys»
}); // KEYS.public_key() → /.well-known/jwks.json «keys»

pub fn sign_es256(signing_input: &str) -> String { «sign»
    let sig = KEYS.sign(&SystemRandom::new(), signing_input.as_bytes()).unwrap(); // r ‖ s = 64 byte «sign»
    format!("{signing_input}.{}", URL_SAFE_NO_PAD.encode(sig.as_ref())) «sign»
}

pub fn verify_es256(token: &str, pub_key: &[u8]) -> Result<Value, AuthError> { «verify»
    let [h, p, s]: [&str; 3] = token.split('.').collect::<Vec<_>>().try_into().map_err(|_| AuthError::BadToken)?;
    let hdr: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(h)?)?;
    if hdr["alg"] != "ES256" { return Err(AuthError::BadAlg); } // ghim thuật toán, không tin header «pin»
    let sig = URL_SAFE_NO_PAD.decode(s)?; «verify»
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, pub_key) «verify»
        .verify(format!("{h}.{p}").as_bytes(), &sig).map_err(|_| AuthError::BadSignature)?; // chỉ cần public key «verify»
    Ok(serde_json::from_slice(&URL_SAFE_NO_PAD.decode(p)?)?) // rồi mới kiểm exp, iss, aud «verify»
}
`,
  },
};

const L = (t: string, tone?: Tone): Line => ({ t, tone });
const C = (t: string, tone: Tone): Chip => ({ t, tone });

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const tool: Tool = TOOLS.includes(inputs.tool as Tool) ? (inputs.tool as Tool) : 'hmac';
  const attack: Attack = ATTACKS.includes(inputs.attack as Attack) ? (inputs.attack as Attack) : 'tamper';
  const r = recorder<S>({
    pkt: null,
    keys: { L: [], R: [], X: [] },
    xOn: false,
    card: null,
    side: null,
    verdict: null,
    checks: [],
  });
  let outcome: { text: string; tone: Tone } = { text: 'dữ liệu đến nơi an toàn', tone: 'ok' };

  /* ---------- Phần chung: bản đồ và hàm băm ---------- */
  r.step(
    {
      title: 'Bốn công cụ, bốn câu hỏi khác nhau',
      note: (
        <>
          <p>
            Backend dùng mật mã mỗi ngày mà ít khi gọi tên: ETag, chữ ký webhook, cột CCCD được mã hoá, JWT, HTTPS. Phía sau chỉ có bốn công
            cụ, và mỗi công cụ trả lời <b>một câu hỏi khác nhau</b>. Hash: "dữ liệu có bị đổi không?". HMAC: "có đúng do người giữ secret
            chung gửi, và không bị sửa?". Mã hoá AES-GCM: "người ngoài có đọc được không?". Chữ ký số: "một bên ký, mọi bên khác kiểm được".
          </p>
          <p>
            Sự cố bảo mật hiếm khi do ai đó "bẻ" được SHA-256 hay AES. Gần như luôn là do <b>chọn sai công cụ</b> hoặc dùng sai cách: hash để
            chống giả mạo, base64 để "mã hoá", nonce bị lặp, so chữ ký bằng <code>==</code>. Mô phỏng đang chạy:{' '}
            <b>{TOOL_LABEL[tool]}</b> trước đòn <b>{ATTACK_LABEL[attack]}</b>.
          </p>
        </>
      ),
      log: log.app(`công cụ: ${TOOL_LABEL[tool]} · tấn công: ${ATTACK_LABEL[attack]}`),
    },
    (s) => {
      s.card = {
        title: 'Câu hỏi bạn cần trả lời → công cụ',
        tone: 'muted',
        lines: [
          L('Dữ liệu có bị đổi (vô tình) trên đường không?       → hash SHA-256', 'kernel'),
          L('Có đúng do bên giữ secret chung gửi, không bị sửa?  → HMAC-SHA256', 'kernel'),
          L('Người ngoài có đọc được nội dung không?             → AES-256-GCM', 'kernel'),
          L('Một bên ký, NHIỀU bên kiểm mà không giữ bí mật?     → chữ ký số', 'kernel'),
          L(''),
          L('Mật khẩu người dùng?  → KHÔNG phải cả bốn: argon2id / bcrypt', 'danger'),
        ],
      };
    },
  );

  r.step(
    {
      title: 'SHA-256: dấu vân tay 32 byte của dữ liệu',
      note: (
        <>
          <p>
            Hàm băm nhận đầu vào bất kỳ (1 byte hay 4 GB) và trả về đúng <b>32 byte</b> (64 ký tự hex). Ba tính chất làm nên giá trị của nó:{' '}
            <b>tất định</b> (cùng đầu vào thì cùng đầu ra, ở mọi máy), <b>một chiều</b> (không có phép "giải SHA-256", chỉ có cách đoán đầu vào
            rồi băm thử), và <b>chống va chạm</b> (chưa ai tìm được hai đầu vào khác nhau cho cùng SHA-256).
          </p>
          <p>
            MD5 và SHA-1 đã gãy tính chống va chạm (SHA-1 bị tạo va chạm thật năm 2017), nên đừng dùng chúng cho việc gì liên quan bảo mật. Một
            lõi CPU có lệnh SHA băm được cỡ 1–2 GB/s: nhanh là ưu điểm khi kiểm file, và là nhược điểm khi lưu mật khẩu.
          </p>
        </>
      ),
      code: 'hashmac:@hash',
      log: log.app(`sha256('${BODY}') = ${cut(H_BODY, 16)}`),
    },
    (s) => {
      s.card = {
        title: 'sha256(body) — giá trị thật',
        tone: 'kernel',
        lines: [
          L('body = ' + BODY),
          L(''),
          L(H_BODY.slice(0, 32), 'kernel'),
          L(H_BODY.slice(32), 'kernel'),
          L(''),
          L('32 byte = 256 bit, dù body dài 31 byte hay 4 GB'),
          L('chạy lại bao nhiêu lần, ở máy nào, cũng ra đúng chuỗi này', 'ok'),
        ],
      };
    },
  );

  r.step(
    {
      title: 'Đổi một ký tự: 63/64 ký tự hex khác hẳn',
      note: (
        <>
          <p>
            Đổi <code>150000</code> thành <code>950000</code>, chỉ một ký tự. Đầu ra khác <b>129/256 bit</b>, gần đúng một nửa, như tung đồng
            xu. Đó là <b>hiệu ứng thác lũ</b> (avalanche): nhìn hai hash không đoán được hai đầu vào giống nhau tới đâu, và không thể sửa đầu vào
            một chút để giữ nguyên hash.
          </p>
          <p>
            Nhờ vậy hash phát hiện được mọi thay đổi, dù chỉ một bit. Câu hỏi quan trọng hơn mà các bước sau sẽ trả lời: phát hiện được, nhưng{' '}
            <b>ai</b> có thể tính ra hash mới cho dữ liệu đã sửa?
          </p>
        </>
      ),
      code: 'hashmac:@hash',
      log: log.app('so sánh: 63/64 ký tự hex khác, 129/256 bit khác'),
    },
    (s) => {
      s.card = {
        title: 'Hiệu ứng thác lũ',
        tone: 'kernel',
        lines: [
          L(BODY + '  →', 'muted'),
          L(H_BODY, 'kernel'),
          L(BODY_BAD + '  →', 'muted'),
          L(H_BODY_BAD, 'danger'),
          L(''),
          L('khác 63/64 ký tự hex · 129/256 bit (≈ một nửa)'),
          L('→ không có "gần đúng": khớp hoàn toàn hoặc không', 'ok'),
        ],
      };
    },
  );

  r.step(
    {
      title: 'Khoá: thứ duy nhất phân biệt bạn với kẻ tấn công',
      note: (
        <>
          <p>
            Thuật toán luôn công khai (nguyên lý Kerckhoffs): kẻ tấn công biết bạn dùng HMAC-SHA256 hay AES-GCM. Thứ hắn không có là{' '}
            <b>khoá</b>. Hash không có khoá, nên ai cũng tính được. HMAC và AES dùng <b>khoá đối xứng</b>: một secret 32 byte mà hai bên cùng
            giữ. Chữ ký số dùng <b>cặp khoá</b>: private key giữ kín để ký, public key phát cho cả thế giới để kiểm.
          </p>
          <p>
            Khoá 256 bit có 2<sup>256</sup> ≈ 1,2·10<sup>77</sup> khả năng, không ai đoán nổi. Khoá bị lộ là vì <b>quản lý kém</b>: commit lên
            git, in ra log, nằm trong biến môi trường của mọi pod. Sinh khoá bằng CSPRNG (<code>openssl rand -base64 32</code>), giữ trong
            KMS/secret manager.
          </p>
        </>
      ),
      log: log.app('khoá đối xứng: 32 byte chung · cặp khoá: private (kín) + public (công khai)'),
    },
    (s) => {
      s.card = {
        title: 'Ai cần giữ gì?',
        tone: 'dns',
        lines: [
          L('Hash SHA-256    không có khoá: ai có dữ liệu cũng tính được', 'kernel'),
          L('HMAC-SHA256     1 secret, bên gửi và bên nhận cùng giữ', 'dns'),
          L('AES-256-GCM     1 khoá, bên mã hoá và bên giải mã cùng giữ', 'dns'),
          L('Chữ ký số       private key: chỉ bên ký giữ', 'dns'),
          L('                public key: ai cũng có, kể cả kẻ tấn công', 'ok'),
          L(''),
          L('2^256 ≈ 1,2·10^77 khả năng → đoán khoá là vô vọng'),
          L('khoá lộ vì: git, log, env, ảnh chụp màn hình…', 'danger'),
        ],
      };
    },
  );

  /* ---------- Kịch bản theo công cụ ---------- */
  const resetForAttack = () => {
    const s = r.state;
    s.verdict = null;
    s.checks = [];
    s.side = null;
  };
  const setPkt = (s: S, layers: [string, Tone][], at: Pos, bad = false) => {
    s.pkt = { layers: layers.map(([text, tone]) => ({ text, tone })), at, bad };
  };

  if (tool === 'hash') {
    const PK: [string, Tone][] = [
      ['shop-api-2.3.tar.gz', 'app'],
      ['sha256 ' + cut(H_REL), 'kernel'],
    ];
    r.step(
      {
        title: 'Phát hành: file kèm SHA256SUMS',
        note: (
          <>
            <p>
              Release server build <code>shop-api-2.3.tar.gz</code> rồi công bố hash của nó trong file <code>SHA256SUMS</code>. Đây là cách các
              bản phân phối Linux, <code>go.sum</code> của Go module hay digest <code>sha256:…</code> của Docker image dùng hash: làm{' '}
              <b>định danh nội dung</b>.
            </p>
            <p>Chú ý: không bên nào giữ khoá. Ai có file cũng tính lại được đúng chuỗi hash này.</p>
          </>
        ),
        code: 'hashmac:@hash',
        log: log.app(`sha256sum shop-api-2.3.tar.gz → ${cut(H_REL, 16)}`),
      },
      (s) => {
        s.keys = { L: [C('không có khoá', 'muted')], R: [C('không có khoá', 'muted')], X: [C('cũng không cần khoá', 'danger')] };
        setPkt(s, PK, 'L');
        s.card = {
          title: 'SHA256SUMS',
          tone: 'kernel',
          lines: [L(`${H_REL.slice(0, 32)}`, 'kernel'), L(`${H_REL.slice(32)}  shop-api-2.3.tar.gz`, 'kernel'), L(''), L('(hash thật của nội dung minh hoạ)', 'muted')],
        };
      },
    );
    r.step(
      {
        title: 'Tải qua CDN: file và checksum đi cùng đường',
        note: (
          <p>
            Máy deploy tải cả file lẫn <code>SHA256SUMS</code> từ cùng một mirror của bên thứ ba. File 48 MB đi qua nhiều chặng: proxy, cache
            CDN, ổ đĩa của mirror. Mỗi chặng đều có thể làm hỏng dữ liệu, vô tình hoặc cố ý.
          </p>
        ),
        log: log.net('GET https://mirror.example/shop-api-2.3.tar.gz (48 MB) + SHA256SUMS'),
      },
      (s) => setPkt(s, PK, 'M'),
    );
    r.step(
      {
        title: 'Máy deploy băm lại và so: khớp',
        note: (
          <>
            <p>
              <code>sha256sum -c SHA256SUMS</code> băm lại file vừa tải và so với chuỗi đã công bố. Khớp: file nguyên vẹn. Tải đứt giữa chừng,
              một bit lật trên đĩa, cache trả nhầm phiên bản: đều bị phát hiện, vì xác suất hai nội dung khác nhau trùng SHA-256 là cỡ 2
              <sup>-256</sup>.
            </p>
          </>
        ),
        code: 'hashmac:@hash',
        log: log.ok('shop-api-2.3.tar.gz: OK'),
      },
      (s) => {
        setPkt(s, PK, 'R');
        s.verdict = { text: 'khớp → cài đặt', tone: 'ok' };
        s.checks = [{ t: 'phát hiện hỏng vô tình', ok: true }];
      },
    );
    r.step(
      {
        title: 'Hash có mặt khắp nơi trong backend',
        note: (
          <p>
            Cùng một ý tưởng "định danh theo nội dung": <b>ETag</b> là hash của response để trình duyệt hỏi "đổi chưa?" (bài{' '}
            <a href="#/lesson/http-caching">HTTP caching</a>); <b>khử trùng lặp</b> file upload bằng cách lưu theo sha256 (hai người up cùng một
            ảnh chỉ tốn một bản); object id của <b>Git</b>; layer của <b>Docker</b>; khoá cache cho một truy vấn dài. Không cái nào trong số này
            cần chống kẻ cố ý.
          </p>
        ),
        code: 'hashmac:@hash',
        log: log.app('ETag: "sha256-6529daac…" · uploads/6529/daac….jpg'),
      },
      (s) => {
        s.card = {
          title: 'Hash dùng ở đâu?',
          tone: 'kernel',
          lines: [
            L('ETag: "6529daac…"        → 304 Not Modified nếu khớp'),
            L('uploads/sha256/6529daac… → cùng nội dung chỉ lưu 1 bản'),
            L('git cat-file -p 1f7a…    → object định danh bằng hash'),
            L('image@sha256:9c1e…       → ghim đúng image, không đổi lén'),
            L(''),
            L('Chung một giả định: KHÔNG có ai cố ý sửa cả dữ liệu lẫn hash', 'danger'),
          ],
        };
      },
    );
    r.step(
      {
        title: 'Hash nhanh nên KHÔNG dùng cho mật khẩu',
        note: (
          <p>
            Một GPU tính SHA-256 cỡ 2·10<sup>10</sup> lần mỗi giây. Lưu <code>sha256(mật khẩu)</code> thì khi lộ DB, mọi mật khẩu 8 ký tự
            thường bị dò ra trong vài giờ, kể cả có salt. Mật khẩu cần hàm băm <b>chậm có chủ đích</b>: argon2id, bcrypt (bài{' '}
            <a href="#/lesson/password-hashing">Lưu mật khẩu</a>).
          </p>
        ),
        log: log.warn('sha256(password) ✗ → argon2id / bcrypt'),
      },
      (s) => {
        s.checks = [{ t: 'phát hiện hỏng vô tình', ok: true }, { t: 'lưu mật khẩu', ok: false }];
      },
    );

    resetForAttack();
    if (attack === 'tamper') {
      r.step(
        {
          title: 'Mirror bị chiếm: kẻ tấn công cài backdoor vào file',
          note: (
            <p>
              Kẻ tấn công kiểm soát mirror (hoặc đứng giữa một kết nối HTTP không mã hoá). Hắn chèn backdoor vào tarball. Nếu chỉ sửa file, máy
              deploy sẽ phát hiện ngay vì hash lệch. Nhưng hắn không dừng ở đó.
            </p>
          ),
          log: log.warn('mirror: shop-api-2.3.tar.gz bị thay (thêm backdoor)'),
        },
        (s) => {
          s.xOn = true;
          setPkt(s, [['tar.gz + backdoor', 'danger'], ['sha256 ' + cut(H_REL), 'kernel']], 'M', true);
          s.card = { title: 'Trên mirror', tone: 'danger', lines: [L('shop-api-2.3.tar.gz   ← đã chèn backdoor', 'danger'), L('SHA256SUMS            ' + cut(H_REL, 16) + '  (chưa sửa)', 'kernel'), L(''), L('nếu dừng ở đây: sha256(file) ≠ SHA256SUMS → bị phát hiện', 'ok')] };
        },
      );
      r.step(
        {
          title: 'Tính lại SHA-256 rồi thay luôn checksum',
          note: (
            <p>
              Hash không có bí mật nào: kẻ tấn công chạy đúng <code>sha256sum</code> như bạn, được hash mới <code>{cut(H_REL_BAD, 12)}</code>, rồi
              sửa dòng tương ứng trong <code>SHA256SUMS</code> trên mirror. Mất chưa tới một giây.
            </p>
          ),
          code: 'hashmac:@hash',
          log: log.warn(`mirror: SHA256SUMS sửa thành ${cut(H_REL_BAD, 16)}`),
        },
        (s) => {
          setPkt(s, [['tar.gz + backdoor', 'danger'], ['sha256 ' + cut(H_REL_BAD), 'danger']], 'M', true);
          s.card = { title: 'Trên mirror', tone: 'danger', lines: [L('shop-api-2.3.tar.gz   ← đã chèn backdoor', 'danger'), L('SHA256SUMS            ' + cut(H_REL_BAD, 16) + '  (đã thay)', 'danger'), L(''), L('sha256(file) = SHA256SUMS → nhìn từ máy deploy: hoàn toàn hợp lệ', 'danger')] };
          s.side = {
            title: 'Kẻ tấn công cần gì?',
            tone: 'danger',
            lines: [L('sha256(file mới) =', 'muted'), L(H_REL_BAD.slice(0, 32), 'danger'), L(H_REL_BAD.slice(32), 'danger'), L(''), L('bí mật cần có: KHÔNG CÓ', 'danger'), L('thời gian: < 1 giây')],
          };
        },
      );
      r.step(
        {
          title: 'Máy deploy kiểm: vẫn KHỚP → chạy backdoor',
          note: (
            <>
              <p>
                File và checksum đều đã bị thay, nên phép so vẫn khớp. Hash chỉ chống sửa đổi khi <b>giá trị hash đến qua một kênh kẻ tấn công
                không chạm được</b>: lấy SHA256SUMS qua HTTPS từ origin, ghim digest ngay trong code hoặc manifest (<code>image@sha256:…</code>,{' '}
                <code>go.sum</code>).
              </p>
              <p>
                Khi không có kênh đó, cần một <b>bí mật</b>: HMAC nếu hai bên chung secret, hoặc <b>ký</b> SHA256SUMS bằng private key (GPG,
                cosign, minisign) để máy deploy kiểm bằng public key đã ghim sẵn. Đổi Inputs sang hai công cụ đó để thấy đòn này bị chặn.
              </p>
            </>
          ),
          code: 'sign:@verify',
          log: [log.warn('shop-api-2.3.tar.gz: OK  ← nhưng là bản có backdoor'), log.warn('deploy: chạy mã của kẻ tấn công')],
        },
        (s) => {
          setPkt(s, [['tar.gz + backdoor', 'danger'], ['sha256 ' + cut(H_REL_BAD), 'danger']], 'R', true);
          s.verdict = { text: 'khớp… nhưng là bản giả', tone: 'danger' };
          s.checks = [{ t: 'phát hiện hỏng vô tình', ok: true }, { t: 'chống kẻ cố ý sửa', ok: false }];
        },
      );
      outcome = { text: 'bị qua mặt: hash không có bí mật', tone: 'danger' };
    } else if (attack === 'nonce') {
      r.step(
        {
          title: 'Hash không có khoá, không có nonce: hoàn toàn tất định',
          note: (
            <p>
              Một biến thể hay gặp: team analytics "ẩn danh hoá" số CCCD bằng <code>sha256(cccd)</code> trước khi xuất dữ liệu cho đối tác, với
              lý do "hash là một chiều, không giải ngược được". Đúng là không có phép giải. Nhưng cùng CCCD luôn ra cùng hash, ở mọi máy.
            </p>
          ),
          code: 'hashmac:@hash',
          log: log.app(`export: sha256('${CCCD}') = ${cut(H_CCCD, 16)}`),
        },
        (s) => {
          s.xOn = true;
          s.card = { title: 'Bảng xuất cho đối tác', tone: 'kernel', lines: [L('customer_ref                                                       tổng chi'), L(`${H_CCCD}  12.400.000`, 'kernel'), L(''), L('"Không có CCCD thật, chỉ có hash" — thật vậy không?', 'muted')] };
        },
      );
      r.step(
        {
          title: 'Dò ngược: chỉ có 10^12 số CCCD',
          note: (
            <>
              <p>
                "Một chiều" chỉ có nghĩa khi đầu vào <b>khó đoán</b>. CCCD có 12 chữ số: tối đa 10<sup>12</sup> khả năng. Một GPU băm SHA-256 cỡ 2·10
                <sup>10</sup> lần/giây, nên thử hết chưa tới 1 phút. Biết cấu trúc (3 số mã tỉnh, 1 số giới tính và thế kỷ, 2 số năm sinh) thì
                còn khoảng 2,5·10<sup>10</sup> khả năng: cỡ 1 giây.
              </p>
              <p>Số điện thoại, email, biển số xe cũng vậy: đầu vào ít khả năng thì hash chỉ là lớp vỏ mỏng.</p>
            </>
          ),
          log: log.warn(`hashcat: ${cut(H_CCCD, 12)} → ${CCCD} (≈ 1 giây)`),
        },
        (s) => {
          s.side = {
            title: 'Kẻ tấn công dò toàn bộ không gian',
            tone: 'danger',
            lines: [L('không gian: 10^12 số (tối đa)'), L('tốc độ 1 GPU: ~2·10^10 sha256/s'), L('vét cạn: 10^12 / 2·10^10 ≈ 50 s'), L('biết cấu trúc: ~2,5·10^10 → ~1 s'), L(''), L(`${cut(H_CCCD, 16)} → ${CCCD}`, 'danger')],
          };
          s.verdict = { text: 'lộ CCCD từ "dữ liệu ẩn danh"', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Cách chữa: thêm một bí mật',
          note: (
            <p>
              Cần nối dữ liệu theo khách mà không cho đối tác dò ngược: dùng <b>HMAC-SHA256 với khoá giữ trong KMS</b> (pseudonymization). Không
              có khoá thì không thể băm thử. Cần đọc lại giá trị gốc: dùng <b>AES-GCM</b>. Chỉ cần thống kê: đừng xuất cột đó.
            </p>
          ),
          code: 'hashmac:@mac',
          log: log.ok('export: hmac(K_export, cccd) = 3f5ff0d5…  (K nằm trong KMS)'),
        },
        (s) => {
          s.verdict = { text: 'HMAC có khoá: không dò ngược được', tone: 'ok' };
          s.checks = [{ t: 'đầu vào ít khả năng + hash trần', ok: false }, { t: 'HMAC với khoá trong KMS', ok: true }];
        },
      );
      outcome = { text: 'hash tất định: dữ liệu ít khả năng bị dò ngược', tone: 'danger' };
    } else if (attack === 'timing') {
      r.step(
        {
          title: 'Đo thời gian khi so checksum?',
          note: (
            <p>
              Máy deploy so hash bằng <code>==</code>: phép so chuỗi dừng ngay ở ký tự sai đầu tiên, nên hash khớp nhiều ký tự đầu thì so lâu hơn
              vài nano giây. Kẻ tấn công đo thời gian để dò từng ký tự của giá trị đang được so. Nhưng ở đây hắn dò được gì?
            </p>
          ),
          code: 'hashmac:@badeq',
          log: log.app('compare(sha256(file), SHA256SUMS) bằng =='),
        },
        (s) => {
          s.xOn = true;
          s.card = { title: 'Phép so ==', tone: 'kernel', lines: [L('so "' + cut(H_REL, 12) + '" với "0…": sai ở ký tự 1 → trả ngay'), L('so "' + cut(H_REL, 12) + '" với "2c0…": sai ở ký tự 3 → lâu hơn một chút'), L(''), L('thời gian ~ số ký tự đầu trùng khớp', 'danger')] };
          s.side = {
            title: 'Thời gian so (minh hoạ, ns)',
            tone: 'muted',
            lines: [L('dò ký tự đầu của hash mong đợi', 'muted')],
            bars: [
              { label: "'0'", v: 41, text: '41' },
              { label: "'1'", v: 41, text: '41' },
              { label: "'2'", v: 47, text: '47', hl: true },
              { label: "'a'", v: 41, text: '41' },
              { label: "'f'", v: 41, text: '41' },
            ],
          };
        },
      );
      r.step(
        {
          title: 'Dò ra… đúng thứ vốn đã công khai',
          note: (
            <p>
              Hắn có thể dò ra hash mong đợi, nhưng <code>SHA256SUMS</code> vốn được công bố cho cả thế giới. Rò rỉ thời gian chỉ nguy hiểm khi
              giá trị đem so là <b>bí mật</b> hoặc được tính từ bí mật: tag HMAC, token đặt lại mật khẩu, API key, session id.
            </p>
          ),
          log: log.app('kết quả dò = SHA256SUMS công khai → không có gì để lấy'),
        },
        (s) => {
          s.verdict = { text: 'không thiệt hại: giá trị công khai', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Thói quen tốt: so giá trị bí mật bằng hàm hằng thời gian',
          note: (
            <p>
              Không phải phân vân từng chỗ: mọi phép so liên quan tới bí mật thì dùng hàm hằng thời gian có sẵn (<code>hmac.Equal</code>,{' '}
              <code>timingSafeEqual</code>, <code>MessageDigest.isEqual</code>, <code>FixedTimeEquals</code>). Chuyển Inputs sang HMAC để xem
              đòn đo thời gian nguy hiểm thật sự ra sao.
            </p>
          ),
          code: 'hashmac:@cteq',
          log: log.ok('quy tắc: bí mật → so hằng thời gian'),
        },
        (s) => {
          s.checks = [{ t: 'so giá trị công khai bằng ==', ok: true }, { t: 'so bí mật bằng ==', ok: false }];
        },
      );
      outcome = { text: 'timing vô hại vì hash vốn công khai', tone: 'ok' };
    } else {
      r.step(
        {
          title: 'Không có tấn công: hash làm tốt việc của nó',
          note: (
            <p>
              Hằng ngày, mối đe doạ với file phát hành là lỗi vô tình: mạng đứt, đĩa hỏng, cache cũ. Hash bắt được hết, chi phí gần như bằng không
              (48 MB băm trong khoảng 30 ms).
            </p>
          ),
          log: log.ok('sha256sum -c: 312/312 file OK'),
        },
        (s) => {
          s.verdict = { text: 'toàn vẹn ✓', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Nhưng hash không trả lời câu hỏi "ai gửi?"',
          note: (
            <p>
              Hash không gắn với danh tính nào. Nó không chứng minh file do team bạn build. Muốn biết "đúng của tôi", cần chữ ký (cosign, GPG) hoặc
              HMAC; muốn giữ bí mật nội dung, cần mã hoá. Đó là ba công cụ còn lại.
            </p>
          ),
          code: 'sign:@sign',
          log: log.app('cosign sign --key k1 image@sha256:… (ký digest)'),
        },
        (s) => {
          s.checks = [{ t: 'toàn vẹn', ok: true }, { t: 'xác thực nguồn gốc', ok: false }, { t: 'bí mật', ok: false }];
        },
      );
      r.step(
        {
          title: 'Kết hợp đúng: ký lên hash',
          note: (
            <p>
              Chữ ký số không ký cả file 48 MB: nó ký <b>hash</b> của file. Docker/cosign ký digest <code>sha256:…</code>, Git ký commit (vốn là
              hash của cây thư mục). Hash cho phép "tóm" dữ liệu lớn thành 32 byte, chữ ký gắn danh tính vào 32 byte đó.
            </p>
          ),
          log: log.ok('verify: chữ ký trên digest hợp lệ với public key đã ghim'),
        },
        () => {},
      );
      outcome = { text: 'toàn vẹn ✓ (khi không có kẻ cố ý)', tone: 'ok' };
    }
  }

  if (tool === 'hmac') {
    const PK: [string, Tone][] = [
      ['t=' + TS, 'muted'],
      ['{…"amount":150000}', 'app'],
      ['v1=' + cut(MAC), 'kernel'],
    ];
    r.step(
      {
        title: 'Hai bên giữ chung một secret 32 byte',
        note: (
          <p>
            Khi bạn đăng ký URL webhook, PayGate sinh một secret ngẫu nhiên 32 byte và cho bạn xem <b>một lần</b>. Bạn cất nó vào secret
            manager; app đọc qua biến môi trường. Từ giờ chỉ hai bên biết secret này. URL webhook thì công khai: ai cũng có thể POST vào đó.
          </p>
        ),
        code: 'hashmac:@secret',
        log: log.app('PAYGATE_WEBHOOK_SECRET nạp từ secret manager (32 byte)'),
      },
      (s) => {
        s.keys = { L: [C('secret whsec_7Kq2…', 'dns')], R: [C('secret whsec_7Kq2…', 'dns')], X: [C('không có secret', 'muted')] };
      },
    );
    r.step(
      {
        title: 'PayGate ký: HMAC-SHA256(secret, timestamp.body)',
        note: (
          <>
            <p>
              HMAC trộn secret vào hàm băm theo một cấu trúc chuẩn: <code>H((K⊕opad) ‖ H((K⊕ipad) ‖ m))</code>. Không có K thì không thể tính ra
              tag đúng cho bất kỳ m nào. Thông điệp được ký gồm cả <b>timestamp</b>, nên kẻ tấn công không thể đổi thời điểm mà giữ nguyên chữ
              ký.
            </p>
          </>
        ),
        code: 'hashmac:@mac',
        log: log.app(`hmac_sha256(secret, "${TS}." + body) = ${cut(MAC, 16)}`),
      },
      (s) => {
        setPkt(s, PK, 'L');
        s.card = {
          title: 'HMAC-SHA256 — giá trị thật',
          tone: 'kernel',
          lines: [
            L('thông điệp = "' + TS + '." + body'),
            L('           = ' + TS + '.' + BODY, 'muted'),
            L('khoá       = whsec_7Kq2… (32 byte, bí mật)', 'dns'),
            L(''),
            L('tag = ' + MAC.slice(0, 32), 'kernel'),
            L('      ' + MAC.slice(32), 'kernel'),
          ],
        };
      },
    );
    r.step(
      {
        title: 'Gửi request kèm header chữ ký',
        note: (
          <p>
            Request đi qua Internet tới endpoint công khai của bạn, với header <code>PayGate-Signature: t={TS},v1={cut(MAC, 8)}</code>. HMAC{' '}
            <b>không giấu nội dung</b>: body vẫn là JSON đọc được (việc giữ bí mật trên đường là của TLS). Nó chỉ trả lời câu hỏi "có đúng từ
            PayGate và nguyên vẹn không?".
          </p>
        ),
        log: log.net(`→ POST /webhooks/paygate  PayGate-Signature: t=${TS},v1=${cut(MAC, 8)}`),
      },
      (s) => setPkt(s, PK, 'M'),
    );
    r.step(
      {
        title: 'Server kiểm: còn mới, tính lại HMAC, so hằng thời gian',
        note: (
          <>
            <p>
              Ba bước theo đúng thứ tự: (1) timestamp lệch không quá 300 giây; (2) tự tính lại HMAC trên <b>body thô</b> (đừng parse JSON rồi
              serialize lại: thứ tự khoá, khoảng trắng đổi là hash đổi); (3) so với chữ ký nhận được bằng hàm <b>hằng thời gian</b>. Khớp mới xử
              lý.
            </p>
          </>
        ),
        code: 'hashmac:@fresh,@remac,@cteq',
        log: log.ok(`|now − t| = 2 s ≤ 300 · HMAC khớp → 200`),
      },
      (s) => {
        setPkt(s, PK, 'R');
        s.verdict = { text: 'chữ ký hợp lệ → xử lý', tone: 'ok' };
        s.checks = [{ t: 'toàn vẹn', ok: true }, { t: 'đúng nguồn (có secret)', ok: true }];
      },
    );
    r.step(
      {
        title: 'Vì sao không tự ghép sha256(secret + body)?',
        note: (
          <>
            <p>
              Trông giống HMAC nhưng gãy: SHA-256 có cấu trúc Merkle–Damgård, nên ai biết <code>sha256(secret ‖ m)</code> và độ dài secret có thể
              tính <code>sha256(secret ‖ m ‖ padding ‖ phần_thêm)</code> mà <b>không cần secret</b> (length extension attack). Kẻ tấn công nối
              thêm <code>&amp;amount=0</code> vào cuối mà chữ ký vẫn đúng.
            </p>
            <p>HMAC được thiết kế để miễn nhiễm với chuyện này. Quy tắc: đừng tự ghép primitive, dùng đúng hàm có tên cho việc đó.</p>
          </>
        ),
        code: 'hashmac:@mac',
        log: log.warn('sha256(secret ‖ body) ✗ length extension · HMAC ✓'),
      },
      (s) => {
        s.side = {
          title: 'Tự chế vs chuẩn',
          tone: 'muted',
          lines: [L('sha256(secret ‖ body)   ✗ length extension', 'danger'), L('sha256(body ‖ secret)   ✗ yếu khi có va chạm', 'danger'), L('HMAC-SHA256(secret, …)  ✓ chuẩn RFC 2104', 'ok')],
        };
      },
    );

    resetForAttack();
    if (attack === 'tamper') {
      r.step(
        {
          title: 'Kẻ giữa đường sửa amount: 150000 → 950000',
          note: (
            <p>
              Kẻ tấn công chặn được request (proxy nội bộ bị chiếm, hoặc chỉ đơn giản là tự POST vào URL công khai) và sửa số tiền. Chữ ký cũ vẫn
              giữ nguyên vì hắn không biết phải đổi thành gì.
            </p>
          ),
          log: log.warn('body sửa: "amount":150000 → 950000'),
        },
        (s) => {
          s.xOn = true;
          s.verdict = null;
          s.side = null;
          setPkt(s, [['t=' + TS, 'muted'], ['{…"amount":950000}', 'danger'], ['v1=' + cut(MAC), 'kernel']], 'M', true);
        },
      );
      r.step(
        {
          title: 'Muốn ký lại? Không có secret',
          note: (
            <p>
              Hắn thử điều duy nhất có thể làm: băm body mới bằng SHA-256 trần và đặt vào header. Hoặc đoán secret: 2<sup>256</sup> khả năng. Cả hai
              đều vô vọng. Đây là khác biệt cốt lõi với hash ở bài trước: giờ có một bí mật mà kẻ tấn công không có.
            </p>
          ),
          log: log.warn(`thử: v1 = sha256(t.body mới) = ${cut(SHA_BAD, 12)}`),
        },
        (s) => {
          setPkt(s, [['t=' + TS, 'muted'], ['{…"amount":950000}', 'danger'], ['v1=' + cut(SHA_BAD), 'danger']], 'M', true);
          s.side = {
            title: 'Kẻ tấn công thử ký lại',
            tone: 'danger',
            lines: [L('sha256(t.body mới) =', 'muted'), L(cut(SHA_BAD, 40), 'danger'), L('HMAC đúng cần secret: 2^256 khả năng', 'muted'), L(''), L('→ không có cách tạo tag hợp lệ', 'ok')],
          };
        },
      );
      r.step(
        {
          title: 'Server tính lại: 8028fee4… ≠ 7f1e1caf… → 401',
          note: (
            <p>
              Server tính HMAC của body <b>nó nhận được</b> bằng secret của nó: <code>{cut(MAC_BAD, 8)}</code>. Không khớp với chữ ký trong
              header, nên trả 401 và không ghi gì cả. Thay đổi một bit ở body hay timestamp đều cho kết quả này.
            </p>
          ),
          code: 'hashmac:@remac,@cteq',
          log: log.ok(`HMAC(body nhận) = ${cut(MAC_BAD, 12)} ≠ header → 401 invalid_signature`),
        },
        (s) => {
          setPkt(s, [['t=' + TS, 'muted'], ['{…"amount":950000}', 'danger'], ['v1=' + cut(SHA_BAD), 'danger']], 'R', true);
          s.card = {
            title: 'Server kiểm chữ ký',
            tone: 'ok',
            lines: [L('HMAC(secret, t.body nhận được) ='), L(MAC_BAD, 'kernel'), L('chữ ký trong header ='), L(SHA_BAD, 'danger'), L(''), L('không khớp → 401, không xử lý', 'ok')],
          };
          s.verdict = { text: 'chặn: 401 invalid_signature', tone: 'ok' };
          s.checks = [{ t: 'toàn vẹn', ok: true }, { t: 'đúng nguồn (có secret)', ok: true }];
        },
      );
      outcome = { text: 'chặn được: không có secret thì không ký lại được', tone: 'ok' };
    } else if (attack === 'nonce') {
      r.step(
        {
          title: 'HMAC không có nonce: cùng request → cùng chữ ký',
          note: (
            <p>
              HMAC tất định. Điều đó không làm lộ secret, nhưng có hệ quả: một request <b>hợp lệ</b> bị chép lại thì vẫn hợp lệ. Kẻ tấn công lấy
              được bản sao request (từ log của proxy, từ máy dev ghi lại traffic) mà không cần sửa một byte nào.
            </p>
          ),
          log: log.warn('kẻ tấn công lưu lại nguyên request evt_2 (body + header)'),
        },
        (s) => {
          s.xOn = true;
          s.side = null;
          setPkt(s, PK, 'M', true);
        },
      );
      r.step(
        {
          title: '1 giờ sau: phát lại y nguyên → timestamp lệch 3.600 s',
          note: (
            <>
              <p>
                Nếu server chỉ kiểm chữ ký (rất nhiều code mẫu chỉ làm vậy), request phát lại được chấp nhận lần nữa: đơn được ghi nhận thanh toán
                hai lần, điểm thưởng cộng hai lần. Vì timestamp nằm <b>trong</b> thông điệp được ký, kẻ tấn công không thể đổi nó thành "bây giờ"
                mà giữ chữ ký đúng.
              </p>
              <p>Server thấy |now − t| = 3.600 s &gt; 300 s → 400.</p>
            </>
          ),
          code: 'hashmac:@fresh',
          log: log.ok('|now − t| = 3600 s > 300 s → 400 stale_timestamp'),
        },
        (s) => {
          setPkt(s, PK, 'R', true);
          s.card = {
            title: 'Phát lại request cũ',
            tone: 'ok',
            lines: [L('t trong header  = ' + TS + ' (10:00:00)'), L('now             = 1796011200 (11:00:00)'), L('lệch            = 3.600 s > 300 s', 'danger'), L('chữ ký          = hợp lệ (vì là bản gốc)', 'muted'), L(''), L('→ 400: chặn nhờ timestamp được ký', 'ok')],
          };
          s.verdict = { text: 'chặn: timestamp quá cũ', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Trong cửa sổ 5 phút: nhớ event id',
          note: (
            <p>
              Phát lại ngay trong 300 giây thì timestamp vẫn hợp lệ. Lớp cuối là <b>khử trùng lặp</b>: ghi event id vào bảng có ràng buộc{' '}
              <code>UNIQUE</code>, lần thứ hai bị bỏ qua. Chính PayGate cũng gửi lại khi bạn trả lỗi, nên lớp này cần có từ đầu (bài{' '}
              <a href="#/lesson/webhooks">Webhook</a>).
            </p>
          ),
          code: 'hashmac:@fresh',
          log: log.ok('INSERT INTO webhook_inbox(event_id) … ON CONFLICT DO NOTHING → 0 dòng'),
        },
        (s) => {
          s.checks = [{ t: 'chữ ký', ok: true }, { t: 'timestamp ≤ 300 s', ok: true }, { t: 'event id UNIQUE', ok: true }];
        },
      );
      outcome = { text: 'chặn phát lại nhờ timestamp ký + event id', tone: 'ok' };
    } else if (attack === 'timing') {
      r.step(
        {
          title: 'Code so chữ ký bằng ==',
          note: (
            <p>
              <code>want == got</code> so từng ký tự và <b>dừng ở ký tự sai đầu tiên</b>. Chữ ký đúng 10 ký tự đầu thì phép so chạy lâu hơn chữ ký
              sai ngay ký tự đầu, chênh vài nano giây. Thời gian phản hồi trở thành kênh rò rỉ thông tin về <b>tag đúng</b> của body do kẻ tấn công
              chọn.
            </p>
          ),
          code: 'hashmac:@badeq',
          log: log.warn('verify(): return want == got'),
        },
        (s) => {
          s.xOn = true;
          setPkt(s, [['t=' + TS, 'muted'], ['{…"amount":950000}', 'danger'], ['v1=0000…', 'danger']], 'M', true);
          s.card = { title: 'want == got, với body giả', tone: 'kernel', lines: [L('want = HMAC(secret, t.body giả) = ' + cut(MAC_BAD, 12) + ' (kẻ tấn công không biết)', 'muted'), L('got  = 0000…  → sai ở ký tự 1 → trả về ngay'), L('got  = 8000…  → đúng ký tự 1, sai ở ký tự 2 → chậm hơn vài ns'), L(''), L('thời gian phản hồi ~ số ký tự đầu đúng', 'danger')] };
        },
      );
      r.step(
        {
          title: 'Dò ký tự đầu: thử 16 giá trị, đo hàng nghìn lần mỗi giá trị',
          note: (
            <>
              <p>
                Kẻ tấn công giữ body giả cố định, thử chữ ký bắt đầu bằng <code>0</code>, <code>1</code>, …, <code>f</code>. Với mỗi giá trị, gửi
                hàng nghìn lần và lấy trung vị để lọc nhiễu mạng. Giá trị nào trung bình chậm hơn chính là ký tự đúng: ở đây là <code>8</code>{' '}
                (tag đúng là <code>{cut(MAC_BAD, 8)}</code>).
              </p>
              <p>Qua Internet, nhiễu (mili giây) lớn hơn tín hiệu (nano giây) rất nhiều nên khó; trong cùng LAN hay cùng vùng cloud, đòn này đã được chứng minh làm được.</p>
            </>
          ),
          log: log.warn("trung vị 10.000 mẫu: '8' chậm hơn ~6 ns"),
        },
        (s) => {
          s.side = {
            title: 'Thời gian so (trung vị, minh hoạ, ns)',
            tone: 'danger',
            lines: [L('ký tự đầu của chữ ký thử', 'muted')],
            bars: [
              { label: "'0'", v: 41, text: '41' },
              { label: "'3'", v: 41, text: '41' },
              { label: "'8'", v: 47, text: '47 ←', hl: true },
              { label: "'c'", v: 41, text: '41' },
              { label: "'f'", v: 42, text: '42' },
            ],
          };
        },
      );
      r.step(
        {
          title: '64 × 16 phép thử thay vì 16^64',
          note: (
            <p>
              Đoán cả chữ ký một lúc cần 16<sup>64</sup> = 2<sup>256</sup> lần thử. Dò từng ký tự chỉ cần 64 vị trí × 16 giá trị = 1.024 nhóm phép
              đo; nhân 10.000 mẫu mỗi nhóm là khoảng 10<sup>7</sup> request: vài giờ. Kết quả: một chữ ký hợp lệ cho body giả{' '}
              <code>amount: 950000</code> mà không cần biết secret.
            </p>
          ),
          log: log.warn('≈ 1.024 × 10.000 ≈ 10^7 request → tag hợp lệ cho body giả'),
        },
        (s) => {
          s.card = {
            title: 'Từng ký tự một',
            tone: 'danger',
            lines: [L('v1=8.......  (1/64)', 'danger'), L('v1=80......  (2/64)', 'danger'), L('v1=802.....  (3/64)', 'danger'), L('…'), L('v1=' + MAC_BAD.slice(0, 40) + '… (64/64)', 'danger'), L(''), L('2^256 lần đoán → ~10^7 request', 'danger')],
          };
          s.verdict = { text: 'rò rỉ: == lộ từng ký tự', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Sửa một dòng: so hằng thời gian',
          note: (
            <p>
              <code>hmac.Equal</code>, <code>crypto.timingSafeEqual</code>, <code>MessageDigest.isEqual</code>,{' '}
              <code>CryptographicOperations.FixedTimeEquals</code>, <code>ring::hmac::verify</code>: đều so <b>hết mọi byte</b> rồi mới trả kết
              quả, nên thời gian không phụ thuộc chỗ sai. Riêng Node: <code>timingSafeEqual</code> ném lỗi nếu hai buffer khác độ dài, phải kiểm độ
              dài trước.
            </p>
          ),
          code: 'hashmac:@cteq',
          log: log.ok('verify(): timingSafeEqual(want, got) → thời gian phẳng'),
        },
        (s) => {
          s.side = {
            title: 'Sau khi sửa (minh hoạ, ns)',
            tone: 'ok',
            lines: [L('mọi giá trị: so đủ 64 ký tự', 'muted')],
            bars: [
              { label: "'0'", v: 88, text: '88' },
              { label: "'3'", v: 88, text: '88' },
              { label: "'8'", v: 88, text: '88' },
              { label: "'c'", v: 88, text: '88' },
              { label: "'f'", v: 88, text: '88' },
            ],
          };
          s.verdict = { text: 'chặn: thời gian không lộ gì', tone: 'ok' };
          s.checks = [{ t: 'so bằng ==', ok: false }, { t: 'so hằng thời gian', ok: true }];
        },
      );
      outcome = { text: '== làm lộ chữ ký; so hằng thời gian thì chặn', tone: 'danger' };
    } else {
      r.step(
        {
          title: 'Không có tấn công: đơn A17 được ghi nhận',
          note: (
            <p>
              Chữ ký hợp lệ, server ghi event vào inbox rồi trả 200 ngay, xử lý sau. Chi phí kiểm HMAC: vài micro giây cho body vài KB, không đáng
              kể so với một query DB.
            </p>
          ),
          log: log.ok('evt_2 payment.succeeded → order A17 paid'),
        },
        (s) => {
          s.verdict = { text: 'hợp lệ → order A17 paid', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Xoay secret không gián đoạn',
          note: (
            <p>
              Secret có thể lộ (nhân viên nghỉ việc, lỡ in log). Quy trình xoay: PayGate cấp secret mới, trong một khoảng thời gian gửi{' '}
              <b>hai chữ ký</b> <code>v1=…,v1=…</code>; server chấp nhận nếu khớp một trong hai secret; hết hạn thì bỏ secret cũ. Không ai bị từ chối
              giữa chừng.
            </p>
          ),
          code: 'hashmac:@secret',
          log: log.app('verify: thử secret_new rồi secret_old (hết hạn 2026-12-07)'),
        },
        (s) => {
          s.keys = { L: [C('secret mới', 'dns'), C('secret cũ (đến 07/12)', 'muted')], R: [C('secret mới', 'dns'), C('secret cũ (đến 07/12)', 'muted')], X: [C('không có secret', 'muted')] };
        },
      );
      r.step(
        {
          title: 'Giới hạn của HMAC: ai kiểm được thì cũng ký được',
          note: (
            <p>
              Bên nhận giữ cùng secret với bên gửi, nên bên nhận cũng có thể <b>tự tạo</b> request "từ PayGate". Giữa hai bên tin nhau thì ổn.
              Nhưng nếu một bên phát token cho 20 service cùng kiểm (JWT HS256), cả 20 service đều giữ quyền ký: lộ một là lộ hết. Lúc đó cần chữ
              ký số.
            </p>
          ),
          log: log.app('HMAC: đối xứng → không chống chối bỏ'),
        },
        (s) => {
          s.checks = [{ t: 'toàn vẹn', ok: true }, { t: 'đúng nguồn', ok: true }, { t: 'chỉ 1 bên ký được', ok: false }];
        },
      );
      outcome = { text: 'hợp lệ; nhớ xoay secret định kỳ', tone: 'ok' };
    }
  }

  if (tool === 'aes') {
    const PK: [string, Tone][] = [
      ['nonce ' + cut(NONCE, 6), 'dns'],
      ['ct ' + cut(CT1, 8), 'kernel'],
      ['tag ' + cut(TAG1, 6), 'ok'],
    ];
    r.step(
      {
        title: 'Envelope encryption: KMS giữ khoá chính, app giữ khoá dữ liệu',
        note: (
          <>
            <p>
              Khoá chính (KEK) nằm trong KMS/HSM và <b>không bao giờ rời khỏi đó</b>. Khoá dữ liệu (DEK, 32 byte) được lưu ở dạng đã bọc bởi KEK.
              Lúc khởi động, app gọi KMS giải bọc DEK và giữ nó trong RAM. Lộ DB, lộ backup, lộ file cấu hình: kẻ tấn công chỉ có DEK đã bọc, vô
              dụng nếu không gọi được KMS.
            </p>
            <p>KMS ghi lại mọi lần giải bọc (audit log) và cho thu hồi quyền tức thì. Đây là lý do không hard-code khoá trong code hay .env.</p>
          </>
        ),
        code: 'seal:@key',
        log: log.app('kms.Decrypt(WRAPPED_DEK_V3) → DEK v3 (32 byte, chỉ trong RAM)'),
      },
      (s) => {
        s.keys = { L: [C('DEK v3 (32 byte)', 'dns'), C('KEK ở KMS', 'muted')], R: [C('DEK v3 (32 byte)', 'dns')], X: [C('không có DEK', 'muted')] };
      },
    );
    r.step(
      {
        title: 'Mỗi lần mã hoá: một nonce 96 bit mới',
        note: (
          <p>
            GCM cần một <b>nonce</b> (number used once) 12 byte cho mỗi lần mã hoá. Nonce không cần bí mật (nó được lưu ngay cạnh bản mã), nhưng
            cặp (khoá, nonce) <b>tuyệt đối không được lặp</b>. Cách an toàn nhất: lấy 12 byte từ CSPRNG mỗi lần gọi.
          </p>
        ),
        code: 'seal:@nonce',
        log: log.app(`nonce = ${NONCE} (crypto/rand)`),
      },
      (s) => {
        s.card = { title: 'Nonce', tone: 'dns', lines: [L(NONCE, 'dns'), L(''), L('12 byte từ CSPRNG · công khai · KHÔNG bao giờ lặp với cùng khoá')] };
      },
    );
    r.step(
      {
        title: 'Mã hoá: AES-256-GCM(DEK, nonce, CCCD, aad)',
        note: (
          <>
            <p>
              Bản rõ <code>{CCCD}</code> (12 byte) thành bản mã <b>đúng 12 byte</b>, kèm <b>tag</b> 16 byte. Tag là "chữ ký" của bản mã: đổi một
              bit ở nonce, bản mã hay AAD là tag không khớp nữa. GCM là chế độ <b>AEAD</b>: mã hoá và xác thực trong một lần gọi, không phải tự ghép
              thêm HMAC.
            </p>
            <p>
              <b>AAD</b> (additional authenticated data) <code>customer:42</code> không bị mã hoá và không lưu vào blob, nhưng được tính vào tag:
              bản mã này chỉ giải được trong ngữ cảnh dòng 42.
            </p>
          </>
        ),
        code: 'seal:@seal,@aad',
        log: log.app(`seal('${CCCD}', aad='customer:42') → ct=${CT1} tag=${cut(TAG1, 8)}`),
      },
      (s) => {
        setPkt(s, PK, 'L');
        s.card = {
          title: 'AES-256-GCM — giá trị thật',
          tone: 'kernel',
          lines: [
            L('bản rõ   ' + CCCD + '        (12 byte)'),
            L('aad      customer:42          (xác thực, không mã hoá)', 'muted'),
            L('nonce    ' + NONCE, 'dns'),
            L('ct       ' + CT1 + '    (12 byte)', 'kernel'),
            L('tag      ' + TAG1, 'ok'),
            L(''),
            L('blob lưu DB = nonce ‖ ct ‖ tag = 12 + 12 + 16 = 40 byte'),
          ],
        };
      },
    );
    r.step(
      {
        title: 'Lưu: nonce ‖ ciphertext ‖ tag cùng key_version',
        note: (
          <p>
            Blob 40 byte vào cột <code>bytea</code>, cạnh <code>key_version = 3</code> để sau này biết dùng DEK nào giải. Người đọc trộm DB, file
            backup hay replica chỉ thấy byte ngẫu nhiên. Bạn không cần (và không nên) mã hoá mọi cột: chỉ những cột mà lộ ra là có hại thật (CCCD,
            số tài khoản, token của bên thứ ba).
          </p>
        ),
        code: 'seal:@store',
        log: log.app("UPDATE customers SET cccd_enc = '\\xa1b2c3…11d374', key_version = 3 WHERE id = 42"),
      },
      (s) => setPkt(s, PK, 'M'),
    );
    r.step(
      {
        title: 'Đọc: kiểm tag trước, đúng mới trả bản rõ',
        note: (
          <>
            <p>
              <code>Open</code> tách nonce, tính lại tag trên bản mã và AAD, so khớp (hằng thời gian, bên trong thư viện), rồi mới trả bản rõ. Tag
              sai thì chỉ có lỗi, không có byte nào của bản rõ.
            </p>
            <p>
              Hệ quả của mã hoá ngẫu nhiên: <code>WHERE cccd_enc = …</code> không dùng được để tìm kiếm. Muốn tra theo CCCD thì thêm cột{' '}
              <b>blind index</b> = HMAC(khoá khác, cccd).
            </p>
          </>
        ),
        code: 'seal:@open,@aad',
        log: log.ok(`open(blob, 42) → '${CCCD}'`),
      },
      (s) => {
        setPkt(s, PK, 'R');
        s.verdict = { text: `giải mã: ${CCCD}`, tone: 'ok' };
        s.checks = [{ t: 'bí mật', ok: true }, { t: 'toàn vẹn (tag)', ok: true }, { t: 'gắn với dòng (AAD)', ok: true }];
      },
    );

    resetForAttack();
    if (attack === 'tamper') {
      r.step(
        {
          title: 'Kẻ có quyền ghi DB sửa 1 byte bản mã',
          note: (
            <>
              <p>
                Hắn không đọc được CCCD, nhưng có thể <b>sửa</b>. Bên trong, GCM mã hoá bằng AES-CTR: bản mã = bản rõ XOR dòng khoá. Lật bit ở byte
                cuối bản mã (<code>e8 → e4</code>) thì byte cuối bản rõ lật đúng bit đó. Thử với giá trị thật: nếu bỏ qua tag, bản rõ giải ra là{' '}
                <code>079203012349</code>, chữ số cuối đổi từ 5 thành 9.
              </p>
              <p>Đó là lý do mã hoá không có xác thực (AES-CTR, AES-CBC trơn) nguy hiểm: kẻ tấn công sửa có chủ đích mà không cần khoá.</p>
            </>
          ),
          log: log.warn(`UPDATE customers SET cccd_enc = …${CT1_FLIP.slice(-4)}… (lật bit)`),
        },
        (s) => {
          s.xOn = true;
          s.verdict = null;
          setPkt(s, [['nonce ' + cut(NONCE, 6), 'dns'], ['ct …' + CT1_FLIP.slice(-6), 'danger'], ['tag ' + cut(TAG1, 6), 'ok']], 'M', true);
          s.side = {
            title: 'Nếu KHÔNG có tag (AES-CTR trơn)',
            tone: 'danger',
            lines: [L('ct gốc   …' + CT1.slice(-8)), L('ct sửa   …' + CT1_FLIP.slice(-8), 'danger'), L('XOR      …0000000c'), L(''), L('bản rõ   079203012345'), L('giải ra  079203012349  ← sửa được', 'danger')],
          };
        },
      );
      r.step(
        {
          title: 'Tag không khớp → Open trả lỗi',
          note: (
            <p>
              Với GCM, tag tính lại trên bản mã đã sửa không khớp tag đã lưu. <code>Open</code> trả lỗi (Go: <code>message authentication failed</code>
              , Java: <code>AEADBadTagException</code>, .NET: <code>AuthenticationTagMismatchException</code>). App không bao giờ thấy bản rõ bị
              sửa, và nên ghi log cảnh báo: dữ liệu đã bị can thiệp.
            </p>
          ),
          code: 'seal:@open',
          log: log.ok('open(blob, 42) → cipher: message authentication failed'),
        },
        (s) => {
          setPkt(s, [['nonce ' + cut(NONCE, 6), 'dns'], ['ct …' + CT1_FLIP.slice(-6), 'danger'], ['tag ' + cut(TAG1, 6), 'ok']], 'R', true);
          s.verdict = { text: 'chặn: tag sai → lỗi', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Chép bản mã của khách 42 sang khách 43? AAD chặn',
          note: (
            <p>
              Đòn tinh vi hơn: không sửa byte nào, chỉ chép nguyên blob hợp lệ của dòng 42 sang dòng 43. Không có AAD, blob vẫn giải mã được và
              khách 43 "mang" CCCD của khách 42. Có AAD <code>customer:43</code> khác lúc mã hoá, tag không khớp → lỗi.
            </p>
          ),
          code: 'seal:@aad',
          log: log.ok("open(blob_của_42, aad='customer:43') → authentication failed"),
        },
        (s) => {
          s.card = { title: 'Hoán đổi dòng', tone: 'ok', lines: [L('blob được tạo với aad = customer:42'), L('đem giải ở dòng 43, aad = customer:43', 'danger'), L(''), L('tag tính lại ≠ tag lưu → lỗi', 'ok')] };
          s.checks = [{ t: 'bí mật', ok: true }, { t: 'chống sửa (tag)', ok: true }, { t: 'chống hoán đổi (AAD)', ok: true }];
        },
      );
      outcome = { text: 'chặn được: tag + AAD phát hiện mọi chỉnh sửa', tone: 'ok' };
    } else if (attack === 'nonce') {
      r.step(
        {
          title: 'Lỗi code: nonce sinh một lần lúc khởi động',
          note: (
            <p>
              Một commit "tối ưu": sinh nonce <b>một lần</b> thành biến global thay vì mỗi lần gọi. Test vẫn xanh: mã hoá rồi giải mã vẫn đúng. Chỉ
              là từ đây, mọi bản ghi mã hoá bằng cùng (DEK, nonce).
            </p>
          ),
          code: 'seal:@nonce',
          log: log.warn(`var nonce = ${NONCE} // dùng chung cho mọi lần Seal`),
        },
        (s) => {
          s.xOn = true;
          s.verdict = null;
          s.card = { title: 'Diff đã merge', tone: 'danger', lines: [L('- nonce := make([]byte, 12); rand.Read(nonce)   // trong Seal()'), L('+ var nonce = mustRand(12)                      // global, 1 lần', 'danger'), L(''), L('unit test: PASS (seal → open vẫn ra đúng bản rõ)', 'muted')] };
        },
      );
      r.step(
        {
          title: 'Kẻ tấn công tự đăng ký tài khoản, biết CCCD của chính mình',
          note: (
            <p>
              Hắn là khách 43, nhập CCCD thật của mình <code>{CCCD_X}</code>. Sau đó có được bản dump DB (backup lộ, SQL injection). Nhìn hai dòng:
              cùng nonce, và bản mã giống nhau ở những vị trí chữ số trùng nhau. Dấu hiệu dòng khoá bị dùng lại.
            </p>
          ),
          log: log.warn('dump: 2 dòng cùng nonce a1b2c3d4…'),
        },
        (s) => {
          s.card = {
            title: 'Bản dump: hai dòng cùng nonce',
            tone: 'danger',
            lines: [L('id  nonce                     ct'), L(`42  ${NONCE}  ${CT1}`, 'kernel'), L(`43  ${NONCE}  ${CT2_SAME}`, 'kernel'), L(''), L('bản rõ dòng 43 (của chính hắn): ' + CCCD_X, 'danger')],
          };
        },
      );
      r.step(
        {
          title: 'XOR hai bản mã = XOR hai bản rõ',
          note: (
            <p>
              Cùng khoá và nonce thì cùng dòng khoá KS. <code>c1 = p1 ⊕ KS</code>, <code>c2 = p2 ⊕ KS</code>, nên <code>c1 ⊕ c2 = p1 ⊕ p2</code>:
              dòng khoá triệt tiêu, AES không còn tham gia. Kiểm bằng giá trị thật: hai vế bằng nhau từng byte.
            </p>
          ),
          log: log.warn(`c1 ⊕ c2 = ${CT_XOR} = p1 ⊕ p2`),
        },
        (s) => {
          s.side = {
            title: 'Dòng khoá triệt tiêu',
            tone: 'danger',
            lines: [L('c1      ' + CT1), L('c2      ' + CT2_SAME), L('c1⊕c2   ' + CT_XOR, 'danger'), L(''), L('p1⊕p2   ' + CT_XOR + '  ✓ bằng nhau', 'danger')],
          };
        },
      );
      r.step(
        {
          title: 'Biết p2 → ra CCCD của khách 42',
          note: (
            <>
              <p>
                <code>p1 = (c1 ⊕ c2) ⊕ p2</code> = <b>{CCCD}</b>. Một tài khoản do hắn tự tạo đủ để giải mọi dòng cùng nonce. Tệ hơn nữa: lặp nonce
                trong GCM còn làm lộ khoá xác thực H, từ đó <b>giả mạo được tag</b> cho bản mã tuỳ ý.
              </p>
              <p>
                Cách chữa: nonce ngẫu nhiên mỗi lần; với nonce ngẫu nhiên 96 bit, NIST khuyến nghị không quá 2<sup>32</sup> lần mã hoá mỗi khoá, nên
                xoay DEK trước ngưỡng đó. Lo nonce trùng thì dùng AES-GCM-SIV hoặc XChaCha20-Poly1305 (nonce 192 bit).
              </p>
            </>
          ),
          code: 'seal:@nonce',
          log: log.warn(`(c1⊕c2)⊕p2 = '${CCCD}' → lộ CCCD khách 42`),
        },
        (s) => {
          s.side = {
            title: 'Giải không cần khoá',
            tone: 'danger',
            lines: [L('c1⊕c2   ' + CT_XOR), L('p2      ' + CCCD_X + ' (ASCII)'), L('p1      ' + CCCD, 'danger'), L(''), L('+ lặp nonce GCM → giả được tag', 'danger')],
          };
          s.verdict = { text: 'lộ CCCD + giả được tag', tone: 'danger' };
          s.checks = [{ t: 'nonce ngẫu nhiên mỗi lần', ok: false }, { t: '≤ 2^32 lần / khoá', ok: false }];
        },
      );
      outcome = { text: 'vỡ hoàn toàn: lặp nonce làm lộ bản rõ', tone: 'danger' };
    } else if (attack === 'timing') {
      r.step(
        {
          title: 'Không có chỗ để so tay: thư viện kiểm tag hằng thời gian',
          note: (
            <p>
              Với AEAD, bạn không tự so tag: <code>Open</code>/<code>Decrypt</code>/<code>doFinal</code> làm việc đó bên trong bằng phép so hằng thời
              gian, rồi chỉ trả về "được" hoặc "lỗi". Đòn đo thời gian kiểu HMAC không có điểm bám. Đừng tự tách tag ra rồi so bằng <code>==</code>.
            </p>
          ),
          code: 'seal:@open',
          log: log.ok('gcm.Open: so tag 16 byte hằng thời gian (trong thư viện)'),
        },
        (s) => {
          s.xOn = true;
          s.side = { title: 'Kẻ tấn công đo được gì?', tone: 'ok', lines: [L('tag sai ở byte 1  → lỗi sau ~X µs'), L('tag sai ở byte 16 → lỗi sau ~X µs'), L(''), L('như nhau → không dò được', 'ok')] };
        },
      );
      r.step(
        {
          title: 'Bẫy anh em: padding oracle với AES-CBC',
          note: (
            <p>
              Hệ thống cũ dùng AES-CBC thường trả <b>lỗi khác nhau</b>: "padding sai" khác "dữ liệu sai". Chỉ cần phân biệt được hai lỗi (qua mã
              lỗi, thông báo hay thời gian), kẻ tấn công giải được toàn bộ bản mã với trung bình khoảng 128 request mỗi byte, không cần khoá. GCM
              không có padding và chỉ có một loại lỗi, nên không có lớp tấn công này.
            </p>
          ),
          log: log.warn('AES-CBC: 400 "bad padding" vs 400 "bad data" → padding oracle'),
        },
        (s) => {
          s.card = { title: 'Lỗi trả về khi giải mã thất bại', tone: 'muted', lines: [L('AES-CBC + thông báo chi tiết   ✗ padding oracle', 'danger'), L('AES-CBC + HMAC (encrypt-then-MAC) ✓ được, nhưng dễ ghép sai'), L('AES-GCM: một lỗi duy nhất       ✓ đơn giản nhất', 'ok')] };
        },
      );
      r.step(
        {
          title: 'Một lỗi, một thông báo',
          note: (
            <p>
              Quy tắc chung cho mọi lỗi giải mã/xác thực: trả về một thông báo chung, ghi chi tiết vào log nội bộ. Kẻ tấn công không nên phân biệt
              được "sai khoá", "sai tag" hay "sai định dạng".
            </p>
          ),
          code: 'seal:@open',
          log: log.ok('open() thất bại → 500 "internal_error" + log nội bộ'),
        },
        (s) => {
          s.verdict = { text: 'không rò rỉ qua thời gian', tone: 'ok' };
          s.checks = [{ t: 'thư viện so tag', ok: true }, { t: 'một loại lỗi', ok: true }];
        },
      );
      outcome = { text: 'AEAD tự lo so tag hằng thời gian', tone: 'ok' };
    } else {
      r.step(
        {
          title: 'Không có tấn công: CCCD an toàn khi DB bị dump',
          note: (
            <p>
              Mã hoá ở tầng ứng dụng bảo vệ đúng các kịch bản phổ biến nhất: backup để lộ, replica cho analytics, DBA tò mò, SQL injection đọc
              bảng. Tất cả chỉ thấy byte ngẫu nhiên.
            </p>
          ),
          log: log.ok('pg_dump: cccd_enc = \\xa1b2c3… (không đọc được)'),
        },
        (s) => {
          s.verdict = { text: 'bí mật ✓ toàn vẹn ✓', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Xoay khoá DEK v3 → v4 không downtime',
          note: (
            <p>
              Tạo DEK v4 (bọc bởi KEK), app nạp cả v3 và v4. Ghi mới bằng v4; đọc thì chọn DEK theo cột <code>key_version</code>. Một job nền đọc
              từng lô dòng v3, giải mã, mã hoá lại bằng v4. Xong thì gỡ v3. Xoay <b>KEK</b> còn rẻ hơn: chỉ bọc lại DEK, không đụng dữ liệu.
            </p>
          ),
          code: 'seal:@key',
          log: log.app('job: re-encrypt key_version=3 → 4 (lô 1.000 dòng)'),
        },
        (s) => {
          s.keys = { L: [C('DEK v4 (ghi)', 'dns'), C('DEK v3 (chỉ đọc)', 'muted')], R: [C('DEK v4', 'dns'), C('DEK v3', 'muted')], X: [C('không có DEK', 'muted')] };
        },
      );
      r.step(
        {
          title: 'Mã hoá ở app KHÔNG che được gì?',
          note: (
            <p>
              App bị chiếm quyền thực thi (RCE) thì DEK trong RAM lộ theo. Log in bản rõ ra trước khi mã hoá cũng lộ. Và "mã hoá ổ đĩa" của cloud
              (TDE, EBS encryption) chỉ chống mất ổ cứng vật lý: ai query được DB vẫn đọc được bản rõ. Biết rõ mình đang chống ai.
            </p>
          ),
          log: log.warn('mối đe doạ còn lại: RCE trong app, log bản rõ'),
        },
        (s) => {
          s.checks = [{ t: 'lộ DB / backup', ok: true }, { t: 'app bị RCE', ok: false }, { t: 'log bản rõ', ok: false }];
        },
      );
      outcome = { text: 'bí mật + toàn vẹn; nhớ xoay khoá', tone: 'ok' };
    }
  }

  if (tool === 'sign') {
    const PK: [string, Tone][] = [
      [cut(JWT_H, 10), 'muted'],
      ['.' + cut(JWT_P, 12), 'app'],
      ['.' + cut(JWT_S, 8), 'kernel'],
    ];
    r.step(
      {
        title: 'Cặp khoá: private key ký, public key kiểm',
        note: (
          <>
            <p>
              auth-server có cặp khoá ECDSA P-256 (thuật toán JWT gọi là <b>ES256</b>). Private key 32 byte nằm trong KMS, chỉ auth-server dùng
              được. Public key được công bố ở <code>/.well-known/jwks.json</code>: orders-service tải về, và kẻ tấn công cũng tải được. Không sao
              cả: public key chỉ dùng để <b>kiểm</b>, không dùng để ký.
            </p>
          </>
        ),
        code: 'sign:@keys',
        log: log.net('GET /.well-known/jwks.json → {"kty":"EC","crv":"P-256","kid":"k1",…}'),
      },
      (s) => {
        s.keys = { L: [C('private key k1', 'dns')], R: [C('public key k1 (JWKS)', 'ok')], X: [C('public key k1 (JWKS)', 'ok')] };
        s.card = { title: 'jwks.json (công khai)', tone: 'ok', lines: [L('{ "kty": "EC", "crv": "P-256", "kid": "k1", "alg": "ES256",'), L('  "x": "' + PUB_X + '",', 'ok'), L('  "y": "…" }'), L(''), L('ai cũng tải được: orders-service, client, kẻ tấn công', 'muted')] };
      },
    );
    r.step(
      {
        title: 'auth-server ký JWT: ES256(header.payload)',
        note: (
          <>
            <p>
              Sau khi user 42 đăng nhập, auth-server ghép <code>base64url(header) + "." + base64url(payload)</code>, băm SHA-256 rồi ký bằng private
              key. Chữ ký 64 byte (r ‖ s) được nối vào cuối. Đây là chữ ký thật, tính bằng node:crypto.
            </p>
            <p>ECDSA cần một số ngẫu nhiên bí mật k cho mỗi lần ký. Thư viện chuẩn tự lo k, bạn không đụng tới.</p>
          </>
        ),
        code: 'sign:@sign',
        log: log.app('sign ES256 kid=k1 sub=42 role=user exp=1796008500'),
      },
      (s) => {
        setPkt(s, PK, 'L');
        s.card = {
          title: 'JWT ES256 — giá trị thật',
          tone: 'kernel',
          lines: [
            L('header  {"alg":"ES256","typ":"JWT","kid":"k1"}', 'muted'),
            L('payload {"sub":"42","role":"user","exp":1796008500}', 'app'),
            L(''),
            L(JWT_H + '.', 'muted'),
            L(JWT_P + '.', 'app'),
            L(JWT_S.slice(0, 43), 'kernel'),
            L(JWT_S.slice(43), 'kernel'),
          ],
        };
      },
    );
    r.step(
      {
        title: 'Client gửi Bearer token tới orders-service',
        note: (
          <p>
            Client giữ JWT và gửi kèm mỗi request: <code>Authorization: Bearer eyJ…</code>. Token đi qua trình duyệt, app mobile, proxy, log.
            Ai cầm nó cũng <b>đọc</b> được payload (chỉ là base64url), nhưng không ai sửa được mà giữ nguyên chữ ký.
          </p>
        ),
        log: log.net('→ GET /orders  Authorization: Bearer eyJhbGciOiJFUzI1NiIs…'),
      },
      (s) => setPkt(s, PK, 'M'),
    );
    r.step(
      {
        title: 'orders-service kiểm bằng public key, ghim ES256',
        note: (
          <>
            <p>
              orders-service <b>không</b> tin trường <code>alg</code> trong header: nó chỉ chấp nhận ES256. Rồi kiểm chữ ký bằng public key, sau
              đó mới đọc <code>exp</code>, <code>iss</code>, <code>aud</code>. Không cần gọi auth-server, không cần secret chung.
            </p>
            <p>
              So với HMAC (HS256): mọi service kiểm token đều phải giữ secret ký, nên 20 service là 20 chỗ có thể lộ quyền in token admin. Với chữ
              ký số, lộ public key chẳng sao; chỉ auth-server ký được.
            </p>
          </>
        ),
        code: 'sign:@pin,@verify',
        log: log.ok('alg=ES256 ✓ · ECDSA verify ✓ · exp còn 15 phút → 200'),
      },
      (s) => {
        setPkt(s, PK, 'R');
        s.verdict = { text: 'chữ ký hợp lệ → user 42', tone: 'ok' };
        s.checks = [{ t: 'toàn vẹn', ok: true }, { t: 'chỉ auth-server ký được', ok: true }, { t: 'bí mật payload', ok: false }];
      },
    );
    r.step(
      {
        title: 'Chiều ngược lại: mã hoá bằng public key',
        note: (
          <p>
            Cặp khoá còn dùng theo chiều kia: ai cũng mã hoá được bằng public key, chỉ người giữ private key giải được. Thực tế hiếm khi mã hoá
            dữ liệu trực tiếp như vậy (RSA-OAEP 2048 bit chỉ mã hoá được khoảng 190 byte, lại chậm). Cách dùng phổ biến là <b>lai</b>: dùng cặp khoá
            để thống nhất một khoá đối xứng, rồi mã hoá dữ liệu bằng AES-GCM. TLS 1.3 làm đúng như vậy: ECDHE trao khoá, server ký bằng private key
            của chứng chỉ, dữ liệu đi bằng AES-GCM (bài <a href="#/lesson/tls-handshake">TLS</a>, <a href="#/lesson/mtls">mTLS</a>).
          </p>
        ),
        log: log.app('TLS 1.3: ECDHE (trao khoá) + ECDSA/RSA (ký) + AES-GCM (dữ liệu)'),
      },
      (s) => {
        s.side = {
          title: 'Bất đối xứng dùng thế nào?',
          tone: 'muted',
          lines: [L('ký:      private key → ai cũng kiểm', 'kernel'), L('mã hoá:  public key → chỉ private giải', 'kernel'), L(''), L('thực tế: trao khoá rồi AES-GCM'), L('TLS, JWT ES256/RS256, cosign, SSH', 'muted')],
        };
      },
    );

    resetForAttack();
    if (attack === 'tamper') {
      r.step(
        {
          title: 'Kẻ tấn công sửa role: user → admin',
          note: (
            <p>
              Hắn decode payload, đổi <code>"role":"user"</code> thành <code>"admin"</code>, encode lại. Phần payload mới khác hẳn, nhưng chữ ký vẫn
              là chữ ký cũ. Hắn có public key, nhưng public key không ký được gì.
            </p>
          ),
          log: log.warn('payload sửa: role=admin'),
        },
        (s) => {
          s.xOn = true;
          s.verdict = null;
          s.side = null;
          setPkt(s, [[cut(JWT_H, 10), 'muted'], ['.' + cut(JWT_P_BAD, 12), 'danger'], ['.' + cut(JWT_S, 8), 'kernel']], 'M', true);
          s.card = { title: 'Payload đã sửa', tone: 'danger', lines: [L('{"sub":"42","role":"admin","exp":1796008500}', 'danger'), L(JWT_P_BAD, 'danger'), L(''), L('chữ ký giữ nguyên: ' + cut(JWT_S, 20), 'muted')] };
        },
      );
      r.step(
        {
          title: 'Verify thất bại → 401',
          note: (
            <p>
              orders-service băm phần <code>header.payload</code> đã sửa và kiểm với chữ ký cũ bằng public key: không khớp. Muốn có chữ ký hợp lệ
              cho payload mới thì cần private key, thứ chưa bao giờ rời khỏi KMS của auth-server.
            </p>
          ),
          code: 'sign:@verify',
          log: log.ok('ECDSA verify(pub, header.payload_mới, sig) = false → 401'),
        },
        (s) => {
          setPkt(s, [[cut(JWT_H, 10), 'muted'], ['.' + cut(JWT_P_BAD, 12), 'danger'], ['.' + cut(JWT_S, 8), 'kernel']], 'R', true);
          s.verdict = { text: 'chặn: chữ ký sai → 401', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Đòn lừa thuật toán: alg=HS256, "secret" = public key',
          note: (
            <>
              <p>
                Mẹo cổ điển: kẻ tấn công đổi header thành <code>"alg":"HS256"</code> và ký HMAC bằng chính <b>public key</b> (vốn công khai) làm
                secret. Thư viện nào tin <code>alg</code> trong header và dùng cùng "key" cho mọi thuật toán sẽ kiểm HMAC bằng public key → khớp →
                admin. Nhiều thư viện JWT từng dính lỗi này.
              </p>
              <p>
                Code đã <b>ghim</b> ES256 nên token bị từ chối trước cả khi kiểm chữ ký. Cùng nhóm lỗi: chấp nhận <code>alg: none</code>.
              </p>
            </>
          ),
          code: 'sign:@pin',
          log: log.ok('alg=HS256 không nằm trong [ES256] → 401 bad_alg'),
        },
        (s) => {
          setPkt(s, [['{"alg":"HS256"}', 'danger'], ['.' + cut(JWT_P_BAD, 12), 'danger'], ['.hmac(pubkey)', 'danger']], 'R', true);
          s.checks = [{ t: 'chữ ký ES256', ok: true }, { t: 'ghim thuật toán', ok: true }, { t: 'tin alg trong header', ok: false }];
        },
      );
      outcome = { text: 'chặn được: không có private key thì không ký được', tone: 'ok' };
    } else if (attack === 'nonce') {
      r.step(
        {
          title: 'ECDSA cũng có nonce: số bí mật k cho mỗi chữ ký',
          note: (
            <p>
              Mỗi lần ký, ECDSA chọn một số ngẫu nhiên bí mật k: <code>r = (k·G).x</code>, <code>s = k⁻¹(z + r·d) mod n</code>, với d là private
              key và z là hash thông điệp. k phải bí mật, không đoán được và <b>không bao giờ lặp</b>. Giả sử một bản build tự viết code ký với
              bộ sinh số ngẫu nhiên hỏng, trả cùng k cho mọi lần.
            </p>
          ),
          code: 'sign:@sign',
          log: log.warn('custom signer: k = weakRand() // lặp lại'),
        },
        (s) => {
          s.xOn = true;
          s.side = null;
          s.card = { title: 'ECDSA ký thế nào', tone: 'kernel', lines: [L('d   private key (bí mật)', 'dns'), L('k   nonce mỗi lần ký (bí mật, không lặp)', 'dns'), L('z   sha256(header.payload)'), L(''), L('r = (k·G).x mod n'), L('s = k⁻¹ · (z + r·d) mod n'), L('chữ ký = (r, s)', 'kernel')] };
        },
      );
      r.step(
        {
          title: 'Hai token cùng r: kẻ tấn công giải ra private key',
          note: (
            <>
              <p>
                Kẻ tấn công thu được hai token của chính mình, thấy cùng r (dấu hiệu k lặp). Hai phương trình, hai ẩn: <code>k = (z1 − z2)/(s1 − s2)</code>
                , rồi <code>d = (s1·k − z1)/r</code>, mọi phép tính mod n. Vài dòng Python là ra private key.
              </p>
              <p>
                Có private key, hắn ký token <code>role: admin</code> cho bất kỳ ai, và mọi service đều chấp nhận. Chuyện có thật: Sony PS3 (2010)
                dùng k cố định; nhiều ví Bitcoin trên Android (2013) lộ khoá vì bộ sinh số ngẫu nhiên lỗi.
              </p>
            </>
          ),
          log: log.warn('r1 = r2 → k = (z1−z2)/(s1−s2) → d = (s1·k − z1)/r → private key lộ'),
        },
        (s) => {
          s.side = {
            title: 'k lặp → giải hệ 2 phương trình',
            tone: 'danger',
            lines: [L('s1 = k⁻¹(z1 + r·d)'), L('s2 = k⁻¹(z2 + r·d)'), L('k  = (z1 − z2) / (s1 − s2)', 'danger'), L('d  = (s1·k − z1) / r', 'danger'), L(''), L('→ ký được token admin', 'danger')],
          };
          s.keys = { L: [C('private key k1', 'dns')], R: [C('public key k1 (JWKS)', 'ok')], X: [C('public key k1', 'ok'), C('private key k1 (LỘ)', 'danger')] };
          s.verdict = { text: 'lộ private key: in token tuỳ ý', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Cách chữa: để thư viện lo k, hoặc dùng Ed25519',
          note: (
            <p>
              Đừng tự cài ECDSA. Thư viện chuẩn sinh k an toàn: RFC 6979 tính k tất định từ private key và thông điệp; Go trộn thêm ngẫu nhiên vào
              (hedged); Ed25519 tất định ngay từ thiết kế. Đã lộ thì phải <b>xoay khoá</b>: sinh k2, công bố trong JWKS, ngừng chấp nhận k1, buộc mọi
              người đăng nhập lại.
            </p>
          ),
          code: 'sign:@sign',
          log: log.ok('ký bằng crypto/ecdsa (k an toàn) · JWKS: thêm k2, gỡ k1'),
        },
        (s) => {
          s.checks = [{ t: 'k từ thư viện / RFC 6979', ok: true }, { t: 'tự cài ECDSA', ok: false }, { t: 'xoay khoá sau sự cố', ok: true }];
        },
      );
      outcome = { text: 'k lặp làm lộ private key: chuyện thật', tone: 'danger' };
    } else if (attack === 'timing') {
      r.step(
        {
          title: 'Kiểm chữ ký chỉ dùng dữ liệu công khai',
          note: (
            <p>
              Verify dùng public key, thông điệp và chữ ký: cả ba kẻ tấn công đều có. Hắn tự chạy verify offline bao nhiêu lần cũng được, nên đo
              thời gian verify của server không cho thêm gì. Đòn đo thời gian kiểu HMAC không áp dụng ở đây.
            </p>
          ),
          code: 'sign:@verify',
          log: log.ok('verify: không có bí mật trong phép kiểm → không gì để rò'),
        },
        (s) => {
          s.xOn = true;
          s.side = { title: 'Kẻ tấn công có những gì?', tone: 'muted', lines: [L('public key       ✓ (JWKS)'), L('header.payload   ✓'), L('chữ ký           ✓'), L(''), L('→ tự verify offline, khỏi đo server', 'ok')] };
        },
      );
      r.step(
        {
          title: 'Phần cần hằng thời gian là lúc KÝ',
          note: (
            <p>
              Ký dùng private key và k, nên rò rỉ thời gian ở bước ký mới nguy hiểm: Minerva và TPM-Fail (2019) khôi phục được private key ECDSA từ
              thời gian ký của vài thư viện và chip TPM. Đây là việc của thư viện và phần cứng; phần của bạn là cập nhật thư viện và giữ khoá trong
              KMS/HSM.
            </p>
          ),
          code: 'sign:@sign',
          log: log.app('ký trong KMS/HSM: private key không bao giờ ra ngoài'),
        },
        () => {},
      );
      r.step(
        {
          title: 'Chỗ bạn PHẢI so hằng thời gian',
          note: (
            <p>
              Ở phía code ứng dụng: so tag HMAC của webhook, so token đặt lại mật khẩu, API key, refresh token. Chữ ký số thì cứ gọi hàm verify
              của thư viện.
            </p>
          ),
          code: 'hashmac:@cteq',
          log: log.ok('checklist: HMAC, token, API key → timingSafeEqual'),
        },
        (s) => {
          s.verdict = { text: 'không rò rỉ: verify không có bí mật', tone: 'ok' };
          s.checks = [{ t: 'verify công khai', ok: true }, { t: 'ký trong KMS', ok: true }];
        },
      );
      outcome = { text: 'timing vô hại với verify', tone: 'ok' };
    } else {
      r.step(
        {
          title: 'Không có tấn công: 20 service cùng kiểm, một bên ký',
          note: (
            <p>
              orders, payments, shipping… đều kiểm JWT bằng public key cache từ JWKS (làm mới mỗi vài phút). auth-server có sập một lúc thì token
              đã phát vẫn kiểm được. Chi phí verify ES256: khoảng vài chục micro giây.
            </p>
          ),
          log: log.ok('verify ES256 ~ 50 µs · JWKS cache 10 phút'),
        },
        (s) => {
          s.verdict = { text: 'hợp lệ', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Xoay khoá: kid trong header, JWKS chứa cả cũ lẫn mới',
          note: (
            <p>
              Thêm public key k2 vào JWKS trước, đợi mọi service cache xong, rồi auth-server mới chuyển sang ký bằng k2. Token cũ ký bằng k1 vẫn
              kiểm được cho tới khi hết hạn (15 phút), sau đó gỡ k1. Trường <code>kid</code> trong header cho biết dùng khoá nào.
            </p>
          ),
          code: 'sign:@keys',
          log: log.app('JWKS: [k1, k2] → ký bằng k2 → sau 15 phút gỡ k1'),
        },
        (s) => {
          s.keys = { L: [C('private key k2', 'dns')], R: [C('public k1 + k2 (JWKS)', 'ok')], X: [C('public k1 + k2', 'ok')] };
        },
      );
      r.step(
        {
          title: 'Chữ ký ≠ giữ bí mật: payload ai cũng đọc',
          note: (
            <p>
              Base64url không phải mã hoá: dán token vào jwt.io là thấy <code>sub</code>, <code>role</code>, <code>exp</code>. Đừng để email, số điện
              thoại hay quyền nội bộ nhạy cảm trong payload (bài <a href="#/lesson/auth-session-jwt">Session vs JWT</a>).
            </p>
          ),
          log: log.app(`base64url -d → {"sub":"42","role":"user","exp":1796008500}`),
        },
        (s) => {
          s.checks = [{ t: 'toàn vẹn', ok: true }, { t: 'xác thực nguồn', ok: true }, { t: 'bí mật payload', ok: false }];
        },
      );
      outcome = { text: 'hợp lệ; chỉ auth-server ký được', tone: 'ok' };
    }
  }

  /* ---------- Phần chung: lỗi hay gặp & bảng chọn ---------- */
  r.step(
    {
      title: 'Lỗi hay gặp: base64 không phải mã hoá',
      note: (
        <p>
          <code>MDc5MjAzMDEyMzQ1</code> trông "khó đọc", nhưng base64 chỉ là cách <b>viết</b> byte bằng 64 ký tự in được. Không có khoá: ai cũng
          decode được trong một lệnh. Hex, URL-encoding, gzip cũng vậy. Thấy cột "mã hoá" mà không có khoá ở đâu cả thì đó là encoding.
        </p>
      ),
      log: log.warn("echo MDc5MjAzMDEyMzQ1 | base64 -d → 079203012345"),
    },
    (s) => {
      s.pkt = null;
      s.xOn = false;
      s.side = null;
      s.verdict = null;
      s.checks = [];
      s.card = {
        title: 'Encoding ≠ encryption',
        tone: 'danger',
        lines: [L('base64("079203012345") = MDc5MjAzMDEyMzQ1'), L('$ echo MDc5MjAzMDEyMzQ1 | base64 -d'), L('079203012345', 'danger'), L(''), L('không khoá = không bí mật', 'danger')],
      };
    },
  );
  r.step(
    {
      title: 'Lỗi hay gặp: dùng ECB và tự chế',
      note: (
        <>
          <p>
            Chế độ <b>ECB</b> mã hoá từng khối 16 byte độc lập: cùng khối bản rõ luôn ra cùng khối bản mã. Hai dòng <code>status=suspended</code>{' '}
            cho ra hai bản mã giống hệt (giá trị thật bên dưới), nên chỉ nhìn bản mã là biết ai bị khoá. Bẫy: trong Java,{' '}
            <code>Cipher.getInstance("AES")</code> mặc định là <code>AES/ECB/PKCS5Padding</code>.
          </p>
          <p>
            "Tự chế" cũng thuộc nhóm này: XOR với một chuỗi cố định, đảo ký tự, ghép hash theo kiểu riêng. Dùng chế độ AEAD (AES-GCM,
            ChaCha20-Poly1305) từ thư viện chuẩn, hoặc thư viện cấp cao như libsodium, Tink.
          </p>
        </>
      ),
      code: 'seal:@seal',
      log: log.warn(`ECB: 2 dòng status=suspended → cùng ${cut(ECB_A, 8)}`),
    },
    (s) => {
      s.card = {
        title: 'Cùng bản rõ "status=suspended" (16 byte) — giá trị thật',
        tone: 'danger',
        lines: [
          L('AES-ECB  dòng 1  ' + ECB_A, 'danger'),
          L('AES-ECB  dòng 2  ' + ECB_A + '  ← giống hệt', 'danger'),
          L('AES-ECB  active  ' + ECB_C, 'muted'),
          L(''),
          L('AES-GCM  dòng 1  ' + GCM_A, 'ok'),
          L('AES-GCM  dòng 2  ' + GCM_B + '  ← nonce khác → khác', 'ok'),
        ],
      };
    },
  );
  r.step(
    {
      title: 'Lỗi hay gặp: Math.random() cho token',
      note: (
        <p>
          <code>Math.random()</code>, <code>math/rand</code>, <code>java.util.Random</code>, <code>System.Random</code> là PRNG thường: nhanh nhưng
          đoán được. V8 dùng xorshift128+, quan sát vài chục giá trị liên tiếp là tính được các giá trị sau. Token đặt lại mật khẩu, session id,
          API key, nonce phải lấy từ <b>CSPRNG</b> của hệ điều hành, đủ 32 byte (256 bit).
        </p>
      ),
      code: 'hashmac:@rand',
      log: log.ok('randomBytes(32).toString("base64url") → 43 ký tự, 256 bit'),
    },
    (s) => {
      s.card = {
        title: 'Nguồn ngẫu nhiên',
        tone: 'muted',
        lines: [
          L('✗ Math.random · math/rand · java.util.Random · System.Random', 'danger'),
          L('✓ crypto.randomBytes · crypto/rand · SecureRandom', 'ok'),
          L('✓ RandomNumberGenerator · ring SystemRandom / OsRng', 'ok'),
          L(''),
          L('token mẫu (32 byte, base64url):'),
          L('6StTkPP4DY_i39U6JumZmfM_6lzHJIgfgI4N0_T5Fa8', 'ok'),
        ],
      };
    },
  );
  r.step(
    {
      title: 'Lỗi hay gặp: khoá nằm trong repo',
      note: (
        <>
          <p>
            Thuật toán đúng, nonce đúng, nhưng <code>WEBHOOK_SECRET=whsec_…</code> nằm trong <code>.env</code> đã commit, hoặc khoá AES được
            hard-code "tạm" trong file config. Xoá ở commit sau là chưa đủ: khoá vẫn nằm trong lịch sử git, trong mọi bản clone, trong cache CI.
          </p>
          <p>
            Khoá đã lộ thì coi như mất: <b>xoay ngay</b> (sinh khoá mới, mã hoá lại hoặc ký lại, thu hồi khoá cũ), rồi mới dọn lịch sử. Phòng từ
            đầu: khoá trong KMS/secret manager, quét repo bằng gitleaks trong CI, không in biến môi trường ra log.
          </p>
        </>
      ),
      log: log.warn('gitleaks: 1 leak · .env:3 PAYGATE_WEBHOOK_SECRET (commit 4e1a9c2)'),
    },
    (s) => {
      s.card = {
        title: 'Khoá bị lộ thì làm gì?',
        tone: 'danger',
        lines: [
          L('$ git log -p --all -S PAYGATE_WEBHOOK_SECRET', 'muted'),
          L('+PAYGATE_WEBHOOK_SECRET=whsec_7Kq2Lx9V…   (commit 4e1a9c2)', 'danger'),
          L(''),
          L('1. xoay khoá NGAY: sinh mới, cập nhật hai phía', 'ok'),
          L('2. thu hồi khoá cũ, kiểm log xem đã bị dùng chưa', 'ok'),
          L('3. dọn lịch sử git (không thay được bước 1)', 'muted'),
          L('4. phòng lại: KMS / secret manager + gitleaks trong CI', 'ok'),
        ],
      };
    },
  );
  r.step(
    {
      title: 'Bảng chọn: nhu cầu → công cụ',
      note: (
        <p>
          Gói cả bài vào một bảng. Mỗi khi thiết kế một tính năng có chữ "bảo mật", hỏi: tôi cần <b>phát hiện sửa</b>, <b>biết ai gửi</b>, hay{' '}
          <b>giấu nội dung</b>? Ai giữ khoá? Bao nhiêu bên cần kiểm? Câu trả lời chỉ ra công cụ.
        </p>
      ),
      log: log.app('chọn công cụ theo câu hỏi, không theo thói quen'),
    },
    (s) => {
      s.card = {
        title: 'Nhu cầu → công cụ',
        tone: 'ok',
        lines: [
          L('Checksum file, ETag, khử trùng lặp           → SHA-256'),
          L('Webhook, API ký request giữa 2 bên           → HMAC-SHA256 + timestamp'),
          L('Cột nhạy cảm trong DB, file trên S3          → AES-256-GCM + KMS'),
          L('JWT cho nhiều service, ký bản phát hành      → ES256 / Ed25519'),
          L('Dữ liệu trên đường truyền                    → TLS (đừng tự làm)'),
          L('Mật khẩu người dùng                          → argon2id / bcrypt'),
          L('Token, session id, nonce                     → CSPRNG 32 byte'),
          L('Ẩn danh hoá giá trị ít khả năng (SĐT, CCCD)  → HMAC có khoá'),
        ],
      };
    },
  );
  r.step(
    {
      title: `Tổng kết: ${TOOL_LABEL[tool]} trước đòn "${ATTACK_LABEL[attack]}"`,
      note: (
        <>
          <p>
            Kết quả: <b>{outcome.text}</b>. Hash chỉ phát hiện thay đổi khi kẻ tấn công không thay được cả hash. HMAC thêm một secret chung,
            nhớ so hằng thời gian và ký kèm timestamp. AES-GCM giữ bí mật và phát hiện sửa, với điều kiện nonce không bao giờ lặp và khoá nằm
            trong KMS. Chữ ký số cho phép một bên ký, nhiều bên kiểm, miễn là ghim thuật toán và để thư viện lo nonce.
          </p>
          <p>
            Thử đổi <b>Công cụ</b> và <b>Tấn công</b> trong Inputs: cùng một đòn "sửa nội dung" qua mặt được hash nhưng bị ba công cụ còn lại chặn;
            đòn "nonce" vô hại với HMAC nhưng phá vỡ hoàn toàn AES-GCM và ECDSA.
          </p>
        </>
      ),
      log: outcome.tone === 'ok' ? log.ok(`kết quả: ${outcome.text}`) : log.warn(`kết quả: ${outcome.text}`),
    },
    (s) => {
      s.verdict = outcome;
      s.checks = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PX: Record<Pos, number> = { L: 200, M: 480, R: 760 };
const PY = 150;
const mono11: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.45, whiteSpace: 'pre', overflow: 'hidden' };

const TABLE: { k: Tool; name: string; key: string; tamper: string; secret: string }[] = [
  { k: 'hash', name: 'SHA-256', key: '—', tamper: 'không', secret: 'không' },
  { k: 'hmac', name: 'HMAC-SHA256', key: 'secret chung', tamper: 'có', secret: 'không' },
  { k: 'aes', name: 'AES-256-GCM', key: 'secret chung', tamper: 'có', secret: 'có' },
  { k: 'sign', name: 'Chữ ký số', key: 'cặp khoá', tamper: 'có', secret: 'không' },
];

function Panel({ title, tone, children }: { title: ReactNode; tone: Tone; children: ReactNode }) {
  return (
    <div className={`minitable tone-${tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
      <div className="minitable-title">{title}</div>
      {children}
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const tool: Tool = TOOLS.includes(inputs.tool as Tool) ? (inputs.tool as Tool) : 'hmac';
  const A = ACT[tool];
  const pkt = s.pkt;
  const layers: PacketLayer[] = pkt ? pkt.layers.map((l) => ({ text: l.text, tone: l.tone })) : [{ text: '…', tone: 'muted' }];
  const cell: CSSProperties = { padding: '3px 6px', whiteSpace: 'nowrap' };
  return (
    <Stage label="Hash, HMAC, AES-GCM và chữ ký số">
      <Box x={14} y={14} w={230} h={100} title={A.L[0]} sub={A.L[1]} tone="app" active={pkt?.at === 'L'}>
        {s.keys.L.map((k, i) => (
          <Pill key={i} x={12} y={50 + i * 24} text={k.t} tone={k.tone} />
        ))}
      </Box>
      <Box x={365} y={14} w={230} h={100} title={A.X[0]} sub={A.X[1]} tone="danger" dashed dim={!s.xOn}>
        {s.keys.X.map((k, i) => (
          <Pill key={i} x={12} y={50 + i * 24} text={k.t} tone={k.tone} />
        ))}
      </Box>
      <Box x={716} y={14} w={230} h={100} title={A.R[0]} sub={A.R[1]} tone="kernel" active={pkt?.at === 'R'}>
        {s.keys.R.map((k, i) => (
          <Pill key={i} x={12} y={50 + i * 24} text={k.t} tone={k.tone} />
        ))}
      </Box>

      <line x1={14} x2={946} y1={PY} y2={PY} style={{ stroke: 'var(--line-2)', strokeDasharray: '5 6' }} />
      {s.xOn && <Wire from={[480, 116]} to={[480, PY - 16]} tone="danger" dashed arrow="end" />}
      <Packet key="pkt" x={PX[pkt?.at ?? 'L']} y={PY} layers={layers} visible={!!pkt} />
      <Label x={14} y={186} size={13} tone="muted">
        {A.ch}
      </Label>

      {/* Thẻ tính toán */}
      <Html x={14} y={196} w={570} h={236}>
        {s.card ? (
          <Panel title={s.card.title} tone={s.card.tone}>
            <div style={{ padding: '3px 8px' }}>
              {s.card.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, minHeight: 16, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
            </div>
          </Panel>
        ) : (
          <Panel title="Giá trị đang tính" tone="muted">
            <div style={{ padding: '6px 8px', color: 'var(--muted)' }}>(chưa có)</div>
          </Panel>
        )}
      </Html>

      {/* Trạng thái */}
      <Html x={14} y={440} w={570} h={92}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ height: '100%', boxSizing: 'border-box', padding: '5px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap' }}>⚙ {TOOL_LABEL[tool]}</span>
            {s.verdict && <span style={{ marginLeft: 'auto', fontWeight: 700, color: `var(--c-${s.verdict.tone})`, whiteSpace: 'nowrap' }}>{s.verdict.text}</span>}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6, alignItems: 'center' }}>
            {s.checks.length === 0 && <span style={{ color: 'var(--muted)' }}>(chưa kiểm gì)</span>}
            {s.checks.map((c, i) => (
              <span
                key={i}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 11.5,
                  padding: '1px 8px',
                  borderRadius: 9,
                  border: `1.5px solid var(--c-${c.ok ? 'ok' : 'danger'})`,
                  color: `var(--c-${c.ok ? 'ok' : 'danger'})`,
                  whiteSpace: 'nowrap',
                }}
              >
                {c.ok ? '✓' : '✗'} {c.t}
              </span>
            ))}
          </div>
        </div>
      </Html>

      {/* Bảng công cụ */}
      <Html x={598} y={196} w={348} h={164}>
        <Panel title="Công cụ nào làm được gì?" tone="dns">
          <table>
            <thead>
              <tr>
                <th style={cell}>công cụ</th>
                <th style={cell}>khoá</th>
                <th style={cell}>chống sửa</th>
                <th style={cell}>bí mật</th>
              </tr>
            </thead>
            <tbody>
              {TABLE.map((t) => (
                <tr key={t.k} className={t.k === tool ? 'is-hl' : undefined}>
                  <td style={{ ...cell, fontWeight: t.k === tool ? 700 : 400 }}>{t.name}</td>
                  <td style={cell}>{t.key}</td>
                  <td style={{ ...cell, color: `var(--c-${t.tamper === 'có' ? 'ok' : 'danger'})` }}>{t.tamper}</td>
                  <td style={{ ...cell, color: `var(--c-${t.secret === 'có' ? 'ok' : 'danger'})` }}>{t.secret}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </Html>

      {/* Bảng phụ: góc nhìn kẻ tấn công / phép đo */}
      <Html x={598} y={368} w={348} h={164}>
        {s.side ? (
          <Panel title={s.side.title} tone={s.side.tone}>
            <div style={{ padding: '3px 8px' }}>
              {s.side.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, minHeight: 16, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
              {s.side.bars?.map((b) => (
                <div key={b.label} style={{ display: 'flex', alignItems: 'center', gap: 6, height: 17, fontWeight: b.hl ? 700 : 400 }}>
                  <span style={{ width: 30, fontFamily: 'var(--mono)', fontSize: 11 }}>{b.label}</span>
                  <span style={{ width: 200, height: 9, display: 'inline-block', position: 'relative' }}>
                    <span
                      style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        height: 9,
                        width: Math.round((b.v / 90) * 200),
                        borderRadius: 3,
                        background: `var(--c-${b.hl ? 'danger' : 'muted'})`,
                      }}
                    />
                  </span>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 11, whiteSpace: 'nowrap' }}>{b.text}</span>
                </div>
              ))}
            </div>
          </Panel>
        ) : (
          <Panel title="Góc nhìn kẻ tấn công" tone="muted">
            <div style={{ padding: '6px 8px', color: 'var(--muted)' }}>{s.xOn ? '(đang quan sát)' : '(chưa xuất hiện)'}</div>
          </Panel>
        )}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao backend cần hiểu mật mã cơ bản</h2>
      <p>
        Bạn gần như không bao giờ phải cài đặt thuật toán mật mã. Nhưng mỗi tuần bạn sẽ phải <b>chọn</b> công cụ: ký webhook bằng gì, mã hoá
        cột nào, JWT dùng HS256 hay ES256, token sinh từ đâu. Chọn sai thì thuật toán mạnh tới đâu cũng vô ích: hash không chống được kẻ cố ý
        sửa, base64 không giấu được gì, AES-GCM với nonce lặp lộ bản rõ chỉ bằng phép XOR.
      </p>

      <h2>Bốn công cụ</h2>
      <ul>
        <li>
          <b>Hash (SHA-256)</b>: dấu vân tay 32 byte, tất định, một chiều, chống va chạm. Không có khoá, nên ai cũng tính được. Dùng cho toàn vẹn
          khi giá trị hash đến qua kênh tin cậy: checksum, ETag, khử trùng lặp, định danh nội dung.
        </li>
        <li>
          <b>HMAC-SHA256</b>: hash có khoá. Chỉ ai giữ secret mới tạo được tag đúng. Dùng khi hai bên tin nhau và chung một secret: webhook, ký
          request giữa các hệ thống, ẩn danh hoá có khoá, blind index.
        </li>
        <li>
          <b>AES-256-GCM</b> (AEAD): mã hoá + xác thực trong một lần gọi. Cần khoá 32 byte và nonce 12 byte không bao giờ lặp. Dùng cho dữ liệu
          nhạy cảm khi lưu (cột DB, file), với khoá quản lý qua KMS.
        </li>
        <li>
          <b>Chữ ký số</b> (ECDSA P-256 / Ed25519 / RSA-PSS): private key ký, public key kiểm. Dùng khi một bên phát hành và nhiều bên kiểm:
          JWT ES256/RS256 cho nhiều service, ký bản phát hành, chứng chỉ TLS.
        </li>
      </ul>

      <h2>Nhu cầu → công cụ</h2>
      <table>
        <thead>
          <tr>
            <th>Nhu cầu</th>
            <th>Công cụ</th>
            <th>Điều kiện bắt buộc</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Phát hiện hỏng file, ETag, khử trùng lặp</td>
            <td>SHA-256</td>
            <td>Hash đi kênh tin cậy nếu có kẻ cố ý</td>
          </tr>
          <tr>
            <td>Webhook, ký request giữa hai bên</td>
            <td>HMAC-SHA256</td>
            <td>So hằng thời gian, ký kèm timestamp, body thô</td>
          </tr>
          <tr>
            <td>Mã hoá cột nhạy cảm, file trên S3</td>
            <td>AES-256-GCM</td>
            <td>Nonce ngẫu nhiên mỗi lần, AAD, khoá trong KMS, xoay khoá</td>
          </tr>
          <tr>
            <td>Token kiểm ở nhiều service</td>
            <td>ES256 / EdDSA</td>
            <td>Ghim thuật toán, xoay khoá theo kid</td>
          </tr>
          <tr>
            <td>Dữ liệu trên đường truyền</td>
            <td>TLS 1.3</td>
            <td>Đừng tự thiết kế giao thức</td>
          </tr>
          <tr>
            <td>Mật khẩu</td>
            <td>argon2id / bcrypt</td>
            <td>
              Xem <a href="#/lesson/password-hashing">Lưu mật khẩu</a>
            </td>
          </tr>
          <tr>
            <td>Token, session id, khoá</td>
            <td>CSPRNG 32 byte</td>
            <td>Không dùng Math.random / math/rand</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Hash để chống giả mạo"</b>: ai sửa được dữ liệu thì cũng tính lại được hash. Cần HMAC hoặc chữ ký.
        </li>
        <li>
          <b>"Hash là một chiều nên an toàn"</b> với dữ liệu ít khả năng (CCCD, số điện thoại, mật khẩu): dò ngược bằng vét cạn trong vài giây.
        </li>
        <li>
          <b>sha256(secret + body)</b> thay cho HMAC: dính length extension. Dùng hàm HMAC của thư viện.
        </li>
        <li>
          <b>So chữ ký/token bằng ==</b>: lộ thời gian. Dùng <code>hmac.Equal</code>, <code>crypto.timingSafeEqual</code>,{' '}
          <code>MessageDigest.isEqual</code>, <code>CryptographicOperations.FixedTimeEquals</code>.
        </li>
        <li>
          <b>Base64/hex = mã hoá</b>: chỉ là encoding, không có khoá.
        </li>
        <li>
          <b>ECB</b>, hoặc <code>Cipher.getInstance("AES")</code> trong Java (mặc định ECB): lộ mẫu lặp, không có toàn vẹn.
        </li>
        <li>
          <b>AES-CBC/CTR không có MAC</b>: sửa được bản mã có chủ đích; CBC với thông báo lỗi chi tiết dính padding oracle.
        </li>
        <li>
          <b>Lặp nonce GCM</b>: nonce cố định, bộ đếm reset sau restart, hai instance cùng bộ đếm. Dùng nonce ngẫu nhiên và xoay khoá trước 2
          <sup>32</sup> lần mã hoá.
        </li>
        <li>
          <b>Tin alg trong header JWT</b>: alg=none, HS256 với public key. Luôn truyền danh sách thuật toán được phép.
        </li>
        <li>
          <b>Khoá trong code/.env commit lên git</b>: lộ vĩnh viễn trong lịch sử. Dùng secret manager/KMS, quét bằng gitleaks.
        </li>
        <li>
          <b>Tự chế</b> thuật toán hay giao thức: không ai review thì đừng tin. Dùng TLS, libsodium, Tink, thư viện JWT có tiếng.
        </li>
      </ul>

      <h2>Quản lý khoá</h2>
      <ul>
        <li>
          <b>Envelope encryption</b>: KEK nằm trong KMS/HSM, chỉ bọc/giải bọc DEK. Dữ liệu mã hoá bằng DEK. Xoay KEK chỉ cần bọc lại DEK; xoay
          DEK cần mã hoá lại dữ liệu (job nền, cột key_version).
        </li>
        <li>
          <b>Tách khoá theo mục đích</b>: khoá mã hoá CCCD khác khoá blind index, khác secret webhook. Lộ một khoá không kéo theo khoá khác.
        </li>
        <li>
          <b>Phiên bản khoá</b>: <code>key_version</code> trong DB, <code>kid</code> trong JWT, hai chữ ký song song khi xoay secret webhook.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Hash và hiệu ứng thác lũ
printf '{"order":"A17","amount":150000}' | sha256sum
printf '{"order":"A17","amount":950000}' | sha256sum

# HMAC-SHA256 như PayGate
printf '1796007600.{"order":"A17","amount":150000}' | openssl dgst -sha256 -hmac "$SECRET"

# Sinh secret/token 32 byte từ CSPRNG
openssl rand -base64 32

# Cặp khoá P-256, ký và kiểm
openssl ecparam -name prime256v1 -genkey -noout -out k1.pem
openssl ec -in k1.pem -pubout -out k1.pub
openssl dgst -sha256 -sign k1.pem -out sig.der msg.txt
openssl dgst -sha256 -verify k1.pub -signature sig.der msg.txt

# Base64 không phải mã hoá; payload JWT ai cũng đọc
echo MDc5MjAzMDEyMzQ1 | base64 -d
echo "$JWT" | cut -d. -f2 | base64 -d 2>/dev/null`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/password-hashing">Lưu mật khẩu</a>, <a href="#/lesson/tls-handshake">TLS</a>,{' '}
        <a href="#/lesson/auth-session-jwt">Session vs JWT</a>, <a href="#/lesson/webhooks">Webhook</a>, <a href="#/lesson/mtls">mTLS</a>,{' '}
        <a href="#/lesson/password-reset">Quên mật khẩu</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'crypto-basics',
  section: 'api',
  order: 714,
  level: 'Junior',
  title: 'Mật mã cho backend: hash, HMAC, mã hoá & chữ ký số',
  short: 'Hash, HMAC & chữ ký',
  summary:
    'Khi nào băm, khi nào mã hoá, khi nào ký: SHA-256, HMAC chống giả mạo, AES-GCM mã hoá dữ liệu, RSA/ECDSA ký và xác minh, cùng các lỗi như so sánh chữ ký không hằng thời gian.',
  code: [
    { name: 'hashmac', lang: 'go', source: '', variants: HASHMAC, caption: 'Hash, HMAC webhook, so sánh hằng thời gian, token' },
    { name: 'seal', lang: 'go', source: '', variants: SEAL, caption: 'AES-256-GCM cho cột nhạy cảm (KMS, nonce, AAD)' },
    { name: 'sign', lang: 'go', source: '', variants: SIGN, caption: 'Ký và kiểm JWT ES256 bằng cặp khoá' },
  ],
  inputs: [
    {
      key: 'tool',
      label: 'Công cụ',
      type: 'select',
      options: [
        { value: 'hash', label: 'Hash SHA-256' },
        { value: 'hmac', label: 'HMAC-SHA256 (webhook)' },
        { value: 'aes', label: 'AES-256-GCM (mã hoá cột DB)' },
        { value: 'sign', label: 'Chữ ký số ES256 (JWT)' },
      ],
    },
    {
      key: 'attack',
      label: 'Tấn công',
      type: 'select',
      options: [
        { value: 'tamper', label: 'Sửa nội dung trên đường' },
        { value: 'nonce', label: 'Nonce lặp / tính tất định' },
        { value: 'timing', label: 'Đo thời gian so sánh' },
        { value: 'none', label: 'Không có tấn công' },
      ],
      hint: 'Cùng một đòn, mỗi công cụ phản ứng khác nhau',
    },
  ],
  defaults: { tool: 'hmac', attack: 'tamper' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Bên gửi / dữ liệu gốc' },
    { tone: 'kernel', label: 'Bên nhận / hash, bản mã, chữ ký' },
    { tone: 'dns', label: 'Khoá bí mật, nonce' },
    { tone: 'ok', label: 'Hợp lệ / public key / bị chặn' },
    { tone: 'danger', label: 'Kẻ tấn công / bị sửa / bị lộ' },
  ],
};

export default lesson;
