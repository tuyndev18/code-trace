import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Flow = 'in' | 'db' | 'out';
type Fault = 'none' | 'sg' | 'nacl' | 'noroute';
type Pos = 'user' | 'igw' | 'pubA' | 'appA' | 'dataA' | 'stripe' | 's3';
const AT: Record<Pos, [number, number]> = {
  user: [64, 106],
  igw: [163, 124],
  pubA: [513, 96],
  appA: [475, 190],
  dataA: [513, 284],
  stripe: [64, 216],
  s3: [64, 326],
};

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}

interface Tbl {
  title: string;
  rows: string[][];
  hl: number[];
  tone: Tone;
}

interface S {
  active: string[];
  bad: string[];
  pkts: Pkt[];
  wires: string[];
  check: Tbl;
  hdr: Tbl;
}

const TF = `# main.tf: mạng cho web + API + Postgres + Redis (AWS; GCP/Azure xem tab Giải thích)
resource "aws_vpc" "main" {
  cidr_block = "10.0.0.0/16"                      # 65.536 địa chỉ riêng
}

locals {
  subnets = {                                     # mỗi tầng trải 2 AZ
    public_a = "10.0.1.0/24", public_b = "10.0.2.0/24"   # ALB, NAT gateway
    app_a = "10.0.11.0/24", app_b = "10.0.12.0/24"       # API, không IP public
    data_a = "10.0.21.0/24", data_b = "10.0.22.0/24"     # Postgres, Redis
  }
}

resource "aws_subnet" "s" {
  for_each          = local.subnets
  vpc_id            = aws_vpc.main.id
  cidr_block        = each.value
  availability_zone = "ap-southeast-1\${substr(each.key, -1, 1)}"
}

resource "aws_internet_gateway" "igw" {
  vpc_id = aws_vpc.main.id
}

resource "aws_nat_gateway" "a" {
  subnet_id     = aws_subnet.s["public_a"].id     # NAT nằm ở subnet PUBLIC
  allocation_id = aws_eip.nat_a.id                # Elastic IP cố định: đối tác whitelist IP này
}

resource "aws_route_table" "public" {             # gắn vào public_a, public_b
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.igw.id      # có route ra IGW = subnet public
  }
}

resource "aws_route_table" "private" {            # gắn vào app_*, data_*
  vpc_id = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.a.id         # chỉ đi ra được, không ai vào được
  }
}

resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.ap-southeast-1.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.private.id]  # S3 đi thẳng, không qua NAT
}

resource "aws_security_group" "alb" {
  vpc_id = aws_vpc.main.id
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "app" {
  vpc_id = aws_vpc.main.id
  ingress {
    from_port       = 8080
    to_port         = 8080
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]  # theo NHÓM, không theo IP
  }
  egress {                                        # Terraform xoá egress mặc định
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "db" {              # không cần egress: SG nhớ trạng thái
  vpc_id = aws_vpc.main.id
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.app.id]
  }
}

resource "aws_network_acl_rule" "app_in_ephemeral" {  # NACL KHÔNG nhớ trạng thái
  network_acl_id = aws_network_acl.app.id
  rule_number    = 140
  egress         = false
  protocol       = "tcp"
  rule_action    = "allow"
  cidr_block     = "0.0.0.0/0"
  from_port      = 1024
  to_port        = 65535                          # chiều về của kết nối app mở ra
}

resource "aws_db_instance" "pg" {
  engine                 = "postgres"
  instance_class         = "db.r6g.large"
  multi_az               = true                   # standby đồng bộ ở AZ b
  publicly_accessible    = false
  db_subnet_group_name   = aws_db_subnet_group.data.name
  vpc_security_group_ids = [aws_security_group.db.id]
}
`;

const T = (needle: string, n = 1) => {
  const i = TF.split('\n').findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`không thấy dòng: ${needle}`);
  return `main.tf:${i + 1}${n > 1 ? `-${i + n}` : ''}`;
};

const USER = '203.0.113.9';
const ALB_PUB = '13.228.40.10';
const ALB = '10.0.1.25';
const API = '10.0.11.17';
const PG = '10.0.21.40';
const REDIS = '10.0.21.51';
const NAT = '10.0.1.200';
const EIP = '13.251.7.20';
const STRIPE = '34.200.1.5';

const L = (t: string): PacketLayer[] => ['IP', { text: t, tone: 'kernel' }];
const DROP: PacketLayer[] = [{ text: '✕ bỏ', tone: 'danger' }, 'TCP'];

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const flow = (['in', 'db', 'out'].includes(String(inputs.flow)) ? inputs.flow : 'in') as Flow;
  const fault = (['none', 'sg', 'nacl', 'noroute'].includes(String(inputs.fault)) ? inputs.fault : 'none') as Fault;

  const r = recorder<S>({
    active: [],
    bad: [],
    pkts: [],
    wires: [],
    check: { title: 'Đang kiểm tra', rows: [], hl: [], tone: 'net' },
    hdr: { title: 'Header gói tin', rows: [], hl: [], tone: 'kernel' },
  });
  const s = r.state;
  const P = (key: string, at: Pos, layers: PacketLayer[]) => {
    s.pkts = [{ key, at, layers }];
  };
  const hide = () => {
    s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
  };
  const chk = (title: string, rows: string[][], hl: number[] = [], tone: Tone = 'net') => {
    s.check = { title, rows, hl, tone };
  };
  const hdr = (src: string, dst: string, note: string, hl: number[] = []) => {
    s.hdr = {
      title: 'Header gói tin',
      rows: [
        ['Nguồn', src],
        ['Đích', dst],
        ['Ghi chú', note],
      ],
      hl,
      tone: 'kernel',
    };
  };
  const faultFlow: Record<Exclude<Fault, 'none'>, Flow[]> = { sg: ['db'], nacl: ['in', 'db', 'out'], noroute: ['out'] };
  const faultLabel: Record<Fault, string> = {
    none: '',
    sg: 'SG của DB thiếu rule từ sg-app',
    nacl: 'NACL subnet app quên cổng ephemeral',
    noroute: 'route table private thiếu 0.0.0.0/0 → NAT',
  };

  /* ---------- Phần chung ---------- */
  r.step(
    {
      title: 'Bản vẽ: một VPC, ba tầng, hai AZ',
      note: (
        <>
          <p>
            Cửa hàng online cần: web/API, Postgres, Redis. Ta tạo một VPC <code>10.0.0.0/16</code> (65.536 địa chỉ riêng) ở region Singapore,
            chia 6 subnet <code>/24</code>: mỗi tầng (public, app, data) có một subnet ở AZ <b>a</b> và một ở AZ <b>b</b>, để mất một data center
            vẫn chạy.
          </p>
          <p className="muted">
            Để dải trống giữa các tầng (1–2, 11–12, 21–22) cho dễ đọc và dễ thêm AZ thứ ba. Tránh trùng dải với VPC khác hoặc mạng văn phòng nếu
            sau này cần peering/VPN.
          </p>
        </>
      ),
      code: T('aws_vpc" "main', 3),
      log: log.net('VPC 10.0.0.0/16 · 6 subnet /24 · 2 AZ'),
    },
    () => {
      s.active = ['vpc'];
      chk('Subnet', [
        ['public-a / b', '10.0.1.0/24, 10.0.2.0/24', 'ALB, NAT'],
        ['app-a / b', '10.0.11.0/24, 10.0.12.0/24', 'API'],
        ['data-a / b', '10.0.21.0/24, 10.0.22.0/24', 'PG, Redis'],
      ]);
    },
  );
  r.step(
    {
      title: 'Public hay private: chỉ khác ở route table',
      note: (
        <>
          <p>
            Không có ô "public" nào để tick. Một subnet là <b>public</b> khi route table của nó có <code>0.0.0.0/0 → internet gateway</code>.
            Subnet <b>private</b> thì <code>0.0.0.0/0 → NAT gateway</code>: máy bên trong đi ra được, nhưng từ Internet không có đường vào.
          </p>
          <p>
            Dòng <code>10.0.0.0/16 → local</code> có sẵn trong mọi route table và không xoá được: mọi subnet trong VPC luôn thấy nhau về mặt định
            tuyến. Chặn hay không là việc của SG/NACL.
          </p>
        </>
      ),
      code: `${T('aws_route_table" "public', 7)},${T('aws_route_table" "private"', 7).split(':')[1]}`,
      log: log.net('rt-public: 0.0.0.0/0 → igw · rt-private: 0.0.0.0/0 → nat'),
    },
    () => {
      s.active = ['igw', 'nat'];
      chk('Route table', [
        ['public', '10.0.0.0/16 → local', '0.0.0.0/0 → igw'],
        ['private', '10.0.0.0/16 → local', '0.0.0.0/0 → nat-a'],
        ['private', 'pl-s3 (prefix list S3)', '→ vpce-s3'],
      ]);
    },
  );
  r.step(
    {
      title: 'Hai lớp lọc: Security Group và Network ACL',
      note: (
        <>
          <p>
            <b>Security Group</b> gắn vào từng network interface (máy, ALB, RDS), chỉ có luật <i>allow</i>, và <b>nhớ trạng thái</b>: kết nối
            được cho vào thì gói trả lời tự được cho ra. Nguồn có thể là một SG khác (<code>sg-alb</code>) thay vì dải IP.
          </p>
          <p>
            <b>Network ACL</b> gắn vào subnet, có cả <i>deny</i>, xét theo số thứ tự, và <b>không nhớ trạng thái</b>: chiều về là một gói độc
            lập, phải có luật riêng cho cổng tạm (ephemeral) 1024–65535. Đa số đội để NACL mặc định (allow all) và dùng SG làm lớp chính.
          </p>
        </>
      ),
      code: `${T('aws_security_group" "app"', 7)},${T('aws_network_acl_rule', 9).split(':')[1]}`,
      log: log.os('SG: stateful · NACL: stateless'),
    },
    () => {
      s.active = [];
      chk('So sánh', [
        ['', 'Security Group', 'Network ACL'],
        ['Gắn vào', 'network interface', 'subnet'],
        ['Trạng thái', 'nhớ (stateful)', 'không (stateless)'],
        ['Luật', 'allow, nguồn = SG/IP', 'allow + deny, theo số'],
      ]);
    },
  );
  if (fault !== 'none') {
    r.step(
      {
        title: `Lỗi cấu hình đang bật: ${fault === 'sg' ? 'SG' : fault === 'nacl' ? 'NACL' : 'route'}`,
        note: (
          <p>
            Môi trường này có một lỗi: <b>{faultLabel[fault]}</b>. Nó làm hỏng luồng:{' '}
            {faultFlow[fault].map((f) => (f === 'in' ? 'khách vào' : f === 'db' ? 'app tới DB' : 'app ra Internet')).join(', ')}.{' '}
            {faultFlow[fault].includes(flow) ? 'Theo dõi gói tin để thấy nó chết ở đâu.' : 'Luồng đang xem không đi qua chỗ hỏng: hãy để ý vì sao.'}
          </p>
        ),
        code:
          fault === 'sg' ? T('aws_security_group" "db"', 8) : fault === 'nacl' ? T('aws_network_acl_rule', 9) : T('aws_route_table" "private"', 7),
        log: log.warn(`cấu hình lỗi: ${faultLabel[fault]}`),
      },
      () => {
        s.bad = fault === 'sg' ? ['pg'] : fault === 'nacl' ? ['appA'] : ['appA'];
      },
    );
  }

  /* ---------- Luồng vào ---------- */
  if (flow === 'in') {
    r.step(
      {
        title: 'Khách mở shop.vn: DNS trả IP public của ALB',
        note: (
          <p>
            <code>shop.vn</code> là bản ghi alias trỏ vào ALB. Trình duyệt kết nối tới <code>{ALB_PUB}:443</code>, cổng nguồn tạm 52311. ALB có
            một node ở mỗi subnet public; DNS trả IP của các node đó.
          </p>
        ),
        code: T('aws_security_group" "alb', 8),
        log: log.app(`${USER}:52311 → ${ALB_PUB}:443`),
      },
      () => {
        s.active = ['user'];
        s.wires = ['user'];
        P('in', 'user', L('TCP 443'));
        hdr(`${USER}:52311`, `${ALB_PUB}:443`, 'HTTPS từ Internet');
      },
    );
    r.step(
      {
        title: 'Internet gateway: IP public ↔ IP riêng',
        note: (
          <p>
            Trong VPC không có máy nào thật sự mang IP public. IGW giữ ánh xạ 1:1 và dịch đích <code>{ALB_PUB}</code> thành <code>{ALB}</code>{' '}
            (IP riêng của node ALB ở public-a), rồi đưa gói vào subnet.
          </p>
        ),
        code: T('aws_internet_gateway', 3),
        log: log.net(`IGW: ${ALB_PUB} → ${ALB}`),
      },
      () => {
        s.active = ['igw'];
        s.wires = ['user', 'igw'];
        P('in', 'igw', L('TCP 443'));
        hdr(`${USER}:52311`, `${ALB}:443`, 'IGW đổi đích', [1]);
      },
    );
    r.step(
      {
        title: 'NACL subnet public: luật 100 cho 443 vào',
        note: (
          <p>
            NACL xét luật theo số từ nhỏ tới lớn, khớp đầu tiên thì dừng. Luật 100 cho TCP 443 từ <code>0.0.0.0/0</code>: qua. Nếu không khớp
            luật nào, luật <code>*</code> cuối cùng chặn.
          </p>
        ),
        log: log.ok('nacl-public in #100 allow tcp 443'),
      },
      () => {
        s.active = ['pubA'];
        P('in', 'pubA', L('TCP 443'));
        chk('NACL public (vào)', [
          ['100', 'tcp 443 từ 0.0.0.0/0', '✓ allow'],
          ['110', 'tcp 1024-65535 từ 0.0.0.0/0', '(chiều về)'],
          ['*', 'mọi thứ còn lại', 'deny'],
        ], [0]);
      },
    );
    r.step(
      {
        title: 'SG của ALB cho 443, ALB chọn api-1',
        note: (
          <>
            <p>
              SG <code>sg-alb</code> cho 443 từ mọi nơi. ALB kết thúc TLS, đọc HTTP, chọn một target đang healthy: <code>api-1</code> ở{' '}
              <code>{API}:8080</code>.
            </p>
            <p>
              ALB là <b>proxy</b>: nó mở một kết nối TCP <b>mới</b> tới api-1 với nguồn là IP riêng của chính nó. IP khách chỉ còn trong header{' '}
              <code>X-Forwarded-For</code>.
            </p>
          </>
        ),
        code: T('aws_security_group" "alb', 8),
        log: log.app(`ALB → target ${API}:8080 (healthy)`),
      },
      () => {
        s.active = ['alb'];
        hdr(`${ALB}:41870`, `${API}:8080`, `kết nối mới · XFF ${USER}`, [0, 1]);
        chk('SG sg-alb (vào)', [['443', '0.0.0.0/0', '✓ allow']], [0], 'ok');
      },
    );
    r.step(
      {
        title: 'Route local: mọi subnet trong VPC thấy nhau',
        note: (
          <p>
            Đích <code>{API}</code> nằm trong <code>10.0.0.0/16</code>, khớp route <code>local</code>. Gói đi thẳng sang subnet app-a, không qua
            router nào bạn quản lý.
          </p>
        ),
        code: T('aws_route_table" "public', 3),
        log: log.net(`${API} khớp 10.0.0.0/16 → local`),
      },
      () => {
        s.wires = ['alb-app'];
        P('in', 'appA', L('TCP 8080'));
        chk('Route table public', [
          ['10.0.0.0/16', 'local', '✓ khớp (dài nhất)'],
          ['0.0.0.0/0', 'igw', ''],
        ], [0]);
      },
    );
    r.step(
      {
        title: 'NACL app và SG app: nguồn là sg-alb',
        note: (
          <>
            <p>
              NACL app cho 8080 từ hai dải public. SG app cho 8080 với nguồn là <b>nhóm</b> <code>sg-alb</code>, không phải dải IP.
            </p>
            <p className="muted">
              ALB tự thêm/bớt node và đổi IP khi co giãn. Tham chiếu theo nhóm nghĩa là "bất cứ ai mang sg-alb", luật luôn đúng mà không phải sửa.
            </p>
          </>
        ),
        code: T('aws_security_group" "app"', 8),
        log: log.ok('sg-app in 8080 từ sg-alb: allow'),
      },
      () => {
        s.active = ['api1'];
        chk('Lọc ở subnet app', [
          ['NACL #100', 'tcp 8080 từ 10.0.1.0/24, 10.0.2.0/24', '✓'],
          ['SG sg-app', 'tcp 8080 từ sg-alb', '✓'],
        ], [0, 1], 'ok');
      },
    );
    r.step(
      {
        title: 'api-1 trả lời: chiều về',
        note: (
          <>
            <p>
              api-1 trả <code>200 OK</code>: gói đi từ <code>{API}:8080</code> tới <code>{ALB}:41870</code>, cổng tạm của ALB. SG nhớ kết nối này
              nên tự cho ra. Nhưng NACL không nhớ gì: cần luật <b>ra</b> cho TCP 1024–65535 tới dải public.
            </p>
            {fault === 'nacl' && <p>NACL app chỉ mở 8080, 5432, 443. Cổng 41870 không khớp luật nào: rơi vào luật <code>*</code> deny.</p>}
          </>
        ),
        code: T('aws_network_acl_rule', 9),
        log: fault === 'nacl' ? log.warn(`nacl-app out DENY ${API}:8080 → ${ALB}:41870`) : log.ok('nacl-app out #120 allow 1024-65535'),
      },
      () => {
        s.active = ['api1'];
        P('back', 'appA', fault === 'nacl' ? DROP : L('200 OK'));
        hdr(`${API}:8080`, `${ALB}:41870`, 'phản hồi tới cổng tạm', [1]);
        chk(
          'NACL app (ra)',
          fault === 'nacl'
            ? [
                ['100', 'tcp 5432 tới 10.0.21.0/24', '✗'],
                ['110', 'tcp 443 tới 0.0.0.0/0', '✗'],
                ['*', 'mọi thứ còn lại', '✕ deny'],
              ]
            : [
                ['100', 'tcp 5432 tới 10.0.21.0/24', '✗'],
                ['120', 'tcp 1024-65535 tới 0.0.0.0/0', '✓ allow'],
              ],
          fault === 'nacl' ? [2] : [1],
          fault === 'nacl' ? 'danger' : 'ok',
        );
      },
    );
    if (fault === 'nacl') {
      r.step(
        {
          title: 'ALB không nhận được trả lời: 504, rồi 503',
          note: (
            <>
              <p>
                Gói SYN-ACK hay dữ liệu từ api-1 đều bị bỏ, nên ALB chờ tới timeout rồi trả khách <code>504 Gateway Timeout</code>. Health check
                cũng thất bại, sau 2–3 lần ALB đánh dấu mọi target unhealthy: <code>503 Service Unavailable</code>.
              </p>
              <p className="muted">Điều khó hiểu: SG đúng hết, app chạy tốt, curl localhost trên máy app vẫn 200.</p>
            </>
          ),
          log: log.warn('ALB: target 10.0.11.17 unhealthy (Target.Timeout) → 503'),
        },
        () => {
          s.bad = ['appA', 'alb'];
          P('back', 'pubA', [{ text: '504 / 503', tone: 'danger' }]);
        },
      );
      r.step(
        {
          title: 'Chẩn đoán: VPC Flow Logs ghi REJECT chiều về',
          note: (
            <p>
              Flow Logs của subnet app có dòng <code>{API} {ALB} 8080 41870 6 ... REJECT</code>: gói <b>đi ra</b> bị từ chối. SG không bao giờ
              chặn chiều về của kết nối đã cho vào, vậy thủ phạm là NACL. Reachability Analyzer cũng chỉ thẳng vào luật NACL.
            </p>
          ),
          code: T('aws_network_acl_rule', 9),
          log: log.os(`flowlog: ${API} ${ALB} 8080 41870 6 REJECT`),
        },
        () => {
          s.active = ['appA'];
        },
      );
      r.step(
        {
          title: 'Sửa: thêm luật cổng ephemeral cả hai chiều',
          note: (
            <p>
              Thêm luật NACL ra (và vào) cho TCP 1024–65535. Hoặc đơn giản hơn: trả NACL về mặc định allow-all và để SG làm việc lọc. Chạy lại:
              trả lời đi qua, target healthy sau 2 lần check.
            </p>
          ),
          code: T('aws_network_acl_rule', 9),
          log: log.ok('nacl-app out #120 allow 1024-65535 · targets healthy'),
        },
        () => {
          s.bad = [];
          P('back', 'appA', L('200 OK'));
          chk('NACL app (ra)', [['120', 'tcp 1024-65535 tới 0.0.0.0/0', '✓ allow']], [0], 'ok');
        },
      );
    }
    r.step(
      {
        title: 'ALB trả về khách qua IGW',
        note: (
          <p>
            ALB gửi phản hồi trên kết nối TLS với khách. Qua IGW, nguồn <code>{ALB}</code> được dịch ngược thành <code>{ALB_PUB}</code>. Khách
            nhận trang sau ~80 ms.
          </p>
        ),
        log: log.ok(`${ALB_PUB}:443 → ${USER}:52311 200 OK`),
      },
      () => {
        s.active = ['user', 'igw'];
        s.wires = ['user', 'igw'];
        P('back', 'user', L('200 OK'));
        hdr(`${ALB_PUB}:443`, `${USER}:52311`, 'IGW đổi nguồn', [0]);
        chk('Kết quả', [['Khách', 'HTTPS 200', '~80 ms']], [0], 'ok');
      },
    );
    r.step(
      {
        title: 'Health check từ cả hai AZ',
        note: (
          <p>
            Mỗi node ALB gọi <code>GET /healthz</code> tới api-1 và api-2 mỗi 10 giây. Vì vậy SG app phải cho sg-alb (không phải chỉ IP node ALB
            ở cùng AZ), và NACL app phải cho cả hai dải public.
          </p>
        ),
        log: log.ok('health: api-1 healthy · api-2 healthy'),
      },
      () => {
        hide();
        s.active = ['alb', 'albB', 'api1', 'api2'];
        s.wires = ['alb-app'];
      },
    );
    r.step(
      {
        title: 'Từ Internet không có đường tới api-1',
        note: (
          <p>
            api-1 không có IP public, route table private không có IGW. Dù ai đó lỡ mở SG app <code>0.0.0.0/0</code>, gói từ Internet vẫn không
            có đường để tới. Chỉ ALB là cửa vào.
          </p>
        ),
        code: T('aws_route_table" "private"', 7),
        log: log.ok('api-1: không IP public, không route từ IGW'),
      },
      () => {
        s.active = ['api1'];
        chk('Đường vào api-1', [
          ['Từ ALB', 'route local + sg-alb', '✓'],
          ['Từ Internet', 'không IP public', '✕ không có đường'],
        ], [1], 'ok');
      },
    );
  }

  /* ---------- Luồng tới DB ---------- */
  if (flow === 'db') {
    r.step(
      {
        title: 'api-1 mở kết nối tới Postgres',
        note: (
          <p>
            Endpoint RDS <code>shop-db.c9x.ap-southeast-1.rds.amazonaws.com</code> phân giải ra IP riêng <code>{PG}</code>. api-1 gửi SYN từ cổng
            tạm 51544 tới 5432.
          </p>
        ),
        code: T('aws_db_instance', 7),
        log: log.app(`connect ${API}:51544 → ${PG}:5432`),
      },
      () => {
        s.active = ['api1'];
        P('db', 'appA', L('SYN 5432'));
        hdr(`${API}:51544`, `${PG}:5432`, 'kết nối DB mới');
      },
    );
    r.step(
      {
        title: 'Route local, NACL app cho ra 5432',
        note: (
          <p>
            <code>{PG}</code> khớp route <code>local</code>. NACL app có luật ra TCP 5432 tới <code>10.0.21.0/24</code>, <code>10.0.22.0/24</code>
            : qua.
          </p>
        ),
        log: log.ok('rt local · nacl-app out #100 allow 5432'),
      },
      () => {
        s.wires = ['app-pg'];
        chk('Ra khỏi subnet app', [
          ['Route', '10.0.0.0/16 → local', '✓'],
          ['NACL app ra #100', 'tcp 5432 tới dải data', '✓'],
        ], [0, 1], 'ok');
      },
    );
    r.step(
      {
        title: 'NACL subnet data cho vào 5432 từ dải app',
        note: <p>NACL data chỉ cho vào 5432 và 6379 từ hai dải app. Từ subnet public (nơi có ALB, NAT) không vào thẳng được tầng data.</p>,
        log: log.ok('nacl-data in #100 allow 5432 từ 10.0.11.0/24'),
      },
      () => {
        P('db', 'dataA', L('SYN 5432'));
        chk('NACL data (vào)', [
          ['100', 'tcp 5432 từ 10.0.11.0/24, .12.0/24', '✓'],
          ['110', 'tcp 6379 từ 10.0.11.0/24, .12.0/24', ''],
          ['*', 'mọi thứ còn lại', 'deny'],
        ], [0], 'ok');
      },
    );
    r.step(
      {
        title: 'SG của DB: 5432 từ sg-app',
        note:
          fault === 'sg' ? (
            <p>
              SG <code>sg-db</code> có luật 5432 từ <code>10.0.10.0/24</code>, dải app cũ trước khi VPC được chia lại. api-1 giờ ở{' '}
              <code>10.0.11.0/24</code>: không khớp. SG không có luật deny, không gửi RST: gói SYN bị <b>bỏ âm thầm</b>.
            </p>
          ) : (
            <p>
              SG <code>sg-db</code> cho 5432 với nguồn là nhóm <code>sg-app</code>. api-1 mang sg-app: qua. Thêm instance API mới, đổi subnet, luật
              vẫn đúng.
            </p>
          ),
        code: T('aws_security_group" "db"', 8),
        log: fault === 'sg' ? log.warn('sg-db: không luật nào khớp → drop') : log.ok('sg-db in 5432 từ sg-app: allow'),
      },
      () => {
        s.active = ['pg'];
        if (fault === 'sg') P('db', 'dataA', DROP);
        chk(
          'SG sg-db (vào)',
          fault === 'sg' ? [['5432', 'từ 10.0.10.0/24 (dải cũ)', '✗ không khớp']] : [['5432', 'từ sg-app', '✓ allow']],
          [0],
          fault === 'sg' ? 'danger' : 'ok',
        );
      },
    );
    if (fault === 'sg') {
      r.step(
        {
          title: 'App thấy: i/o timeout, không phải refused',
          note: (
            <>
              <p>
                Go: <code>dial tcp {PG}:5432: i/o timeout</code>. Java: <code>SocketTimeoutException: Connect timed out</code>. Pool không lấy
                được kết nối, mọi request cần DB chết sau 2–30 giây tuỳ timeout.
              </p>
              <p className="muted">
                Timeout (không ai trả lời) gần như luôn là SG/NACL/route. "Connection refused" nghĩa là gói tới được máy nhưng không ai listen cổng
                đó.
              </p>
            </>
          ),
          log: log.warn(`dial tcp ${PG}:5432: i/o timeout`),
        },
        () => {
          s.bad = ['pg', 'api1'];
        },
      );
      r.step(
        {
          title: 'Chẩn đoán: Flow Logs REJECT ở ENI của RDS',
          note: (
            <p>
              Flow Logs ghi <code>{API} {PG} 51544 5432 6 ... REJECT</code> ở network interface của RDS. Gói đã tới nơi nhưng bị từ chối ở cửa: SG
              hoặc NACL data. NACL data cho dải app (bước trước), vậy là SG. So nguồn trong luật với IP của api-1 là thấy lệch.
            </p>
          ),
          code: T('aws_security_group" "db"', 8),
          log: log.os(`flowlog eni-rds: ${API} ${PG} 51544 5432 6 REJECT`),
        },
        () => {
          s.active = ['pg'];
        },
      );
      r.step(
        {
          title: 'Sửa: nguồn là sg-app thay vì CIDR',
          note: (
            <p>
              Đổi luật thành <code>security_groups = [sg-app]</code>. Luật theo nhóm không bao giờ lệch khi đổi dải IP, autoscaling hay thêm AZ.
              SYN đi qua, kết nối được lập.
            </p>
          ),
          code: T('aws_security_group" "db"', 8),
          log: log.ok('sg-db in 5432 từ sg-app'),
        },
        () => {
          s.bad = [];
          P('db', 'dataA', L('SYN 5432'));
          chk('SG sg-db (vào)', [['5432', 'từ sg-app', '✓ allow']], [0], 'ok');
        },
      );
    }
    r.step(
      {
        title: 'Postgres trả SYN-ACK: chiều về',
        note: (
          <>
            <p>
              SG <code>sg-db</code> nhớ kết nối nên cho SYN-ACK ra, dù SG này <b>không có luật egress nào</b>. NACL data có luật ra 1024–65535.
              Gói tới subnet app: NACL app phải có luật <b>vào</b> cho cổng 51544.
            </p>
            {fault === 'nacl' && <p>NACL app chỉ cho vào 8080. Cổng 51544 rơi vào luật deny cuối: SYN-ACK bị bỏ.</p>}
          </>
        ),
        code: T('aws_network_acl_rule', 9),
        log: fault === 'nacl' ? log.warn(`nacl-app in DENY ${PG}:5432 → ${API}:51544`) : log.ok('SYN-ACK → api-1 · kết nối ESTABLISHED'),
      },
      () => {
        s.active = ['pg', 'api1'];
        P('db-back', 'appA', fault === 'nacl' ? DROP : L('SYN-ACK'));
        hdr(`${PG}:5432`, `${API}:51544`, 'chiều về, tới cổng tạm', [1]);
        chk(
          'NACL app (vào)',
          fault === 'nacl'
            ? [
                ['100', 'tcp 8080 từ dải public', '✗'],
                ['*', 'mọi thứ còn lại', '✕ deny'],
              ]
            : [
                ['100', 'tcp 8080 từ dải public', '✗'],
                ['140', 'tcp 1024-65535 từ 0.0.0.0/0', '✓ allow'],
              ],
          [1],
          fault === 'nacl' ? 'danger' : 'ok',
        );
      },
    );
    if (fault === 'nacl') {
      r.step(
        {
          title: 'Triệu chứng giống hệt lỗi SG: timeout',
          note: (
            <p>
              Từ phía app vẫn là <code>i/o timeout</code>. Nhưng Flow Logs khác: SYN được <b>ACCEPT</b> ở RDS, còn REJECT nằm ở subnet app với cổng
              đích 51544. Gói đi được, gói về bị chặn: dấu hiệu của NACL quên cổng ephemeral.
            </p>
          ),
          log: log.os(`flowlog: ${PG} ${API} 5432 51544 6 REJECT`),
        },
        () => {
          s.bad = ['appA'];
        },
      );
      r.step(
        {
          title: 'Sửa: luật 140 cho 1024–65535 vào subnet app',
          note: <p>Thêm luật vào cho cổng tạm. SYN-ACK đi qua, kết nối được lập. Mọi kết nối app mở ra (DB, Redis, NAT, S3) đều cần luật này.</p>,
          code: T('aws_network_acl_rule', 9),
          log: log.ok('nacl-app in #140 allow 1024-65535'),
        },
        () => {
          s.bad = [];
          P('db-back', 'appA', L('SYN-ACK'));
          chk('NACL app (vào)', [['140', 'tcp 1024-65535 từ 0.0.0.0/0', '✓ allow']], [0], 'ok');
        },
      );
    }
    r.step(
      {
        title: 'Postgres không có IP public',
        note: (
          <p>
            <code>publicly_accessible = false</code>, subnet data không có route ra IGW. Từ Internet, cổng 5432 không tồn tại: không thể bị dò mật
            khẩu, không bị quét bởi botnet. Đây là lớp bảo vệ mạnh nhất, mạnh hơn mọi luật SG.
          </p>
        ),
        code: T('publicly_accessible'),
        log: log.ok('pg: chỉ có IP 10.0.21.40'),
      },
      () => {
        hide();
        s.active = ['pg'];
        chk('Ai tới được 5432?', [
          ['api-1, api-2', 'sg-app', '✓'],
          ['ALB, NAT', 'không có sg-app', '✕'],
          ['Internet', 'không IP public', '✕'],
        ], [0], 'ok');
      },
    );
    r.step(
      {
        title: 'Redis: cùng một mẫu, cổng 6379',
        note: (
          <p>
            ElastiCache Redis ở <code>{REDIS}</code>, SG cho 6379 từ sg-app. Redis không có mật khẩu mặc định; nếu lỡ ra Internet thì bị chiếm
            trong vài phút. Đặt ở subnet data và bật AUTH/TLS.
          </p>
        ),
        log: log.ok(`${API} → ${REDIS}:6379 OK`),
      },
      () => {
        s.active = ['redis'];
        s.wires = ['app-redis'];
        P('redis', 'dataA', L('TCP 6379'));
        hdr(`${API}:40112`, `${REDIS}:6379`, 'cache');
      },
    );
    r.step(
      {
        title: 'Standby ở AZ b: failover đổi DNS',
        note: (
          <p>
            <code>multi_az = true</code>: RDS giữ một standby đồng bộ ở data-b. Khi primary hỏng, RDS trỏ endpoint DNS sang <code>10.0.22.40</code>{' '}
            trong 60–120 giây. App phải phân giải lại và bỏ kết nối cũ: xem bài <i>DNS khi chạy production</i>.
          </p>
        ),
        code: T('multi_az'),
        log: log.net('rds failover: endpoint → 10.0.22.40'),
      },
      () => {
        hide();
        s.active = ['pg', 'pgB'];
        s.wires = ['repl'];
      },
    );
    r.step(
      {
        title: 'Khác AZ thì tốn thêm tiền và ~1 ms',
        note: (
          <p>
            Traffic giữa hai AZ tính phí $0,01/GB mỗi chiều và thêm khoảng 0,5–1 ms. api-2 ở AZ b gọi primary ở AZ a là chuyện bình thường, nhưng
            với service trò chuyện nhiều (Redis, gRPC nội bộ) nên ưu tiên gọi trong cùng AZ.
          </p>
        ),
        log: log.os('cross-AZ: $0,01/GB mỗi chiều'),
      },
      () => {
        s.active = ['api2', 'pg'];
        s.wires = [];
      },
    );
    r.step(
      {
        title: 'Admin vào DB thế nào? Không mở 5432',
        note: (
          <p>
            Không cho DB IP public, không mở 5432 cho IP văn phòng. Dùng SSM Session Manager chuyển tiếp cổng qua một instance trong VPC (không
            cần mở cổng SSH, có log ai vào lúc nào), hoặc bastion nhỏ ở subnet public chỉ cho SSH từ VPN.
          </p>
        ),
        log: log.app('aws ssm start-session --document-name AWS-StartPortForwardingSessionToRemoteHost'),
      },
      () => {
        s.active = ['api1', 'pg'];
        chk('Truy cập quản trị', [
          ['SSM port forward', 'không mở cổng vào', '✓ khuyên dùng'],
          ['Bastion SSH', 'chỉ từ VPN', 'được'],
          ['DB IP public', 'mở 5432', '✕ tránh'],
        ], [0], 'ok');
      },
    );
  }

  /* ---------- Luồng ra Internet ---------- */
  if (flow === 'out') {
    r.step(
      {
        title: 'api-1 gọi Stripe: đích là IP public',
        note: (
          <p>
            Thanh toán: api-1 gọi <code>https://api.stripe.com</code>, phân giải ra <code>{STRIPE}</code>. Gói đi từ <code>{API}:50122</code>,
            một IP riêng không ai trên Internet trả lời được.
          </p>
        ),
        log: log.app(`connect ${API}:50122 → ${STRIPE}:443`),
      },
      () => {
        s.active = ['api1'];
        P('out', 'appA', L('TCP 443'));
        hdr(`${API}:50122`, `${STRIPE}:443`, 'HTTPS ra ngoài');
      },
    );
    r.step(
      {
        title: 'Route table private: 0.0.0.0/0 → NAT',
        note:
          fault === 'noroute' ? (
            <p>
              Route table private chỉ còn dòng <code>local</code> và prefix list của S3 (ai đó xoá route NAT khi dọn Terraform). <code>{STRIPE}</code>{' '}
              không khớp dòng nào: gói bị bỏ, không có thông báo lỗi nào gửi về.
            </p>
          ) : (
            <p>
              <code>{STRIPE}</code> không khớp <code>10.0.0.0/16</code>, khớp <code>0.0.0.0/0 → nat-a</code>. Gói được chuyển tới NAT gateway ở
              subnet public-a.
            </p>
          ),
        code: T('aws_route_table" "private"', 7),
        log: fault === 'noroute' ? log.warn(`no route to ${STRIPE}: drop`) : log.net(`${STRIPE} khớp 0.0.0.0/0 → nat-a`),
      },
      () => {
        if (fault === 'noroute') P('out', 'appA', DROP);
        else {
          s.wires = ['app-nat'];
          P('out', 'pubA', L('TCP 443'));
        }
        chk(
          'Route table private',
          fault === 'noroute'
            ? [
                ['10.0.0.0/16', 'local', '✗'],
                ['pl-s3', 'vpce-s3', '✗'],
                ['(không có 0.0.0.0/0)', '', '✕ bỏ gói'],
              ]
            : [
                ['10.0.0.0/16', 'local', '✗'],
                ['pl-s3', 'vpce-s3', '✗'],
                ['0.0.0.0/0', 'nat-a', '✓ khớp'],
              ],
          [2],
          fault === 'noroute' ? 'danger' : 'ok',
        );
      },
    );
    if (fault === 'noroute') {
      r.step(
        {
          title: 'App thấy: timeout tới mọi API bên ngoài',
          note: (
            <p>
              <code>Post "https://api.stripe.com/v1/charges": dial tcp {STRIPE}:443: i/o timeout</code>. Cùng lúc: gửi email qua SendGrid, gọi
              API vận chuyển đều timeout. Nhưng DB, Redis, ALB vẫn chạy bình thường: chỉ đường ra Internet hỏng.
            </p>
          ),
          log: log.warn(`dial tcp ${STRIPE}:443: i/o timeout`),
        },
        () => {
          s.bad = ['appA'];
        },
      );
      r.step(
        {
          title: 'Chẩn đoán: route table, không phải SG',
          note: (
            <p>
              Flow Logs không có dòng REJECT nào (gói chưa tới được NIC nào để bị từ chối). Mở route table của subnet app-a: không có{' '}
              <code>0.0.0.0/0</code>. <code>aws ec2 describe-route-tables</code> hoặc Reachability Analyzer báo "no route to destination".
            </p>
          ),
          code: T('aws_route_table" "private"', 7),
          log: log.os('reachability: NO_ROUTE_TO_DESTINATION (rtb-private)'),
        },
        () => {
          s.active = ['appA'];
        },
      );
      r.step(
        {
          title: 'Sửa: thêm lại route tới NAT',
          note: <p>Thêm <code>0.0.0.0/0 → nat-a</code> vào route table private (bằng Terraform, để lần sau không ai xoá tay nữa). Gói đi tiếp tới NAT.</p>,
          code: T('nat_gateway_id'),
          log: log.ok('rtb-private: 0.0.0.0/0 → nat-a'),
        },
        () => {
          s.bad = [];
          s.wires = ['app-nat'];
          P('out', 'pubA', L('TCP 443'));
          chk('Route table private', [['0.0.0.0/0', 'nat-a', '✓ khớp']], [0], 'ok');
        },
      );
    }
    r.step(
      {
        title: 'NAT gateway đổi nguồn sang IP của nó',
        note: (
          <p>
            NAT gateway thay nguồn <code>{API}:50122</code> bằng <code>{NAT}:1032</code> (IP riêng của chính nó trong public-a), ghi vào bảng NAT,
            rồi gửi theo route table public. NAT cần nằm ở subnet <b>public</b> chính vì vậy.
          </p>
        ),
        code: T('aws_nat_gateway', 4),
        log: log.net(`SNAT ${API}:50122 → ${NAT}:1032`),
      },
      () => {
        s.active = ['nat'];
        hdr(`${NAT}:1032`, `${STRIPE}:443`, 'NAT đã đổi nguồn', [0]);
      },
    );
    r.step(
      {
        title: 'Qua IGW: Stripe chỉ thấy Elastic IP',
        note: (
          <p>
            IGW dịch <code>{NAT}</code> thành Elastic IP <code>{EIP}</code>. Mọi instance private đi ra đều mang IP này. Đối tác yêu cầu whitelist
            IP thì đưa họ đúng một địa chỉ cố định đó.
          </p>
        ),
        code: T('allocation_id'),
        log: log.net(`${EIP}:1032 → ${STRIPE}:443`),
      },
      () => {
        s.active = ['igw', 'stripe'];
        s.wires = ['app-nat', 'nat-igw', 'stripe'];
        P('out', 'stripe', L('TCP 443'));
        hdr(`${EIP}:1032`, `${STRIPE}:443`, 'Elastic IP của NAT', [0]);
      },
    );
    r.step(
      {
        title: 'Stripe trả lời: về EIP → NAT → api-1',
        note: (
          <>
            <p>
              Phản hồi đi ngược: IGW → NAT (tra bảng: <code>1032</code> thuộc <code>{API}:50122</code>) → subnet app-a. NACL app phải cho vào cổng
              tạm 50122.
            </p>
            {fault === 'nacl' && <p>NACL app không có luật 1024–65535: phản hồi của Stripe bị bỏ ở cửa subnet. App thấy timeout.</p>}
          </>
        ),
        code: T('aws_network_acl_rule', 9),
        log: fault === 'nacl' ? log.warn(`nacl-app in DENY ${STRIPE}:443 → ${API}:50122`) : log.ok(`${STRIPE}:443 → ${API}:50122 200`),
      },
      () => {
        s.active = ['nat', 'api1'];
        P('out-back', 'appA', fault === 'nacl' ? DROP : L('200 OK'));
        hdr(`${STRIPE}:443`, `${API}:50122`, 'NAT đã dịch ngược', [1]);
        chk(
          'NACL app (vào)',
          fault === 'nacl' ? [['*', 'mọi thứ còn lại', '✕ deny']] : [['140', 'tcp 1024-65535 từ 0.0.0.0/0', '✓ allow']],
          [0],
          fault === 'nacl' ? 'danger' : 'ok',
        );
      },
    );
    if (fault === 'nacl') {
      r.step(
        {
          title: 'Sửa: mở cổng ephemeral cho chiều về',
          note: (
            <p>
              Flow Logs subnet app: <code>{STRIPE} {API} 443 50122 6 REJECT</code>. Thêm luật NACL vào cho 1024–65535. Phản hồi tới api-1, request
              thanh toán hoàn tất.
            </p>
          ),
          code: T('aws_network_acl_rule', 9),
          log: log.ok('nacl-app in #140 allow 1024-65535'),
        },
        () => {
          P('out-back', 'appA', L('200 OK'));
          chk('NACL app (vào)', [['140', 'tcp 1024-65535 từ 0.0.0.0/0', '✓ allow']], [0], 'ok');
        },
      );
    }
    r.step(
      {
        title: 'Upload ảnh lên S3: không qua NAT',
        note: (
          <>
            <p>
              Route table private có dòng <code>pl-s3 → vpce-s3</code> (gateway endpoint). Đích là IP của S3 khớp prefix list đó, cụ thể hơn{' '}
              <code>0.0.0.0/0</code>, nên gói đi thẳng tới S3 trong mạng AWS, không qua NAT.
            </p>
            {fault === 'noroute' && <p className="muted">Vì thế khi thiếu route NAT, upload S3 vẫn chạy: một manh mối tốt khi chẩn đoán.</p>}
          </>
        ),
        code: T('aws_vpc_endpoint', 6),
        log: log.ok('PUT s3://shop-images/p/8812.jpg qua vpce-s3'),
      },
      () => {
        s.active = ['vpce', 's3'];
        s.wires = ['vpce'];
        P('s3', 's3', L('TCP 443'));
        hdr(`${API}:50340`, '52.219.x.x:443 (S3)', 'qua gateway endpoint');
        chk('Route table private', [
          ['pl-s3', 'vpce-s3', '✓ khớp (cụ thể hơn)'],
          ['0.0.0.0/0', 'nat-a', ''],
        ], [0], 'ok');
      },
    );
    r.step(
      {
        title: 'Tiền: NAT tính phí theo từng GB',
        note: (
          <p>
            NAT gateway tính khoảng $0,045/giờ và <b>$0,045 cho mỗi GB</b> đi qua. Đẩy 3 TB ảnh mỗi tháng lên S3 qua NAT: 3.000 × 0,045 = $135,
            cộng $33 tiền giờ. Gateway endpoint cho S3 và DynamoDB miễn phí. Kéo image Docker từ ECR qua NAT cũng tốn tương tự: dùng interface
            endpoint.
          </p>
        ),
        log: log.os('NAT: $0,045/GB · gateway endpoint S3: $0'),
      },
      () => {
        hide();
        s.active = ['nat'];
        chk('Chi phí / tháng (3 TB lên S3)', [
          ['Qua NAT', '3.000 GB × $0,045', '$135 + $33 giờ'],
          ['Qua vpce-s3', 'gateway endpoint', '$0'],
        ], [1], 'ok');
      },
    );
    r.step(
      {
        title: 'Mỗi AZ một NAT gateway',
        note: (
          <p>
            Bản vẽ chỉ có nat-a. api-2 ở AZ b đi ra qua nat-a: tốn phí cross-AZ, và khi AZ a sự cố thì AZ b cũng mất Internet dù máy vẫn sống. Production
            nên có NAT ở mỗi AZ và route table private riêng cho từng AZ.
          </p>
        ),
        code: T('aws_nat_gateway', 4),
        log: log.warn('api-2 (AZ b) → nat-a (AZ a): phụ thuộc chéo AZ'),
      },
      () => {
        s.active = ['api2', 'nat'];
        s.wires = [];
      },
    );
    r.step(
      {
        title: 'Kết nối im lặng 350 giây bị NAT cắt',
        note: (
          <p>
            NAT gateway xoá dòng NAT của kết nối TCP im lặng quá 350 giây. Kết nối gRPC hay DB tới dịch vụ ngoài qua NAT mà không có keepalive sẽ
            "chết lặng": gói tiếp theo nhận RST. Đặt TCP keepalive dưới 350 giây (ví dụ 60 giây).
          </p>
        ),
        log: log.warn('NAT idle timeout 350s → RST'),
      },
      () => {
        s.active = ['nat'];
      },
    );
    r.step(
      {
        title: 'Chặn đi ra: SG không hiểu tên miền',
        note: (
          <p>
            SG egress <code>0.0.0.0/0</code> nghĩa là app bị chiếm quyền có thể gửi dữ liệu đi bất cứ đâu. SG chỉ lọc theo IP/cổng, mà IP của
            Stripe đổi liên tục. Muốn "chỉ cho ra *.stripe.com" thì cần lớp hiểu SNI/tên miền: AWS Network Firewall, hoặc egress proxy (Squid,
            Envoy) đặt trước NAT.
          </p>
        ),
        code: T('egress {', 5),
        log: log.os('egress: allowlist theo domain cần firewall/proxy'),
      },
      () => {
        s.active = ['api1', 'nat'];
        chk('Lọc đường ra', [
          ['SG egress', 'IP/cổng', 'không theo domain'],
          ['Network Firewall', 'SNI: *.stripe.com', '✓ theo domain'],
          ['Egress proxy', 'CONNECT host:443', '✓ có log'],
        ], [1], 'ok');
      },
    );
  }

  /* ---------- Kết ---------- */
  r.step(
    {
      title: 'Trên GCP và Azure',
      note: (
        <p>
          Khái niệm giống, tên khác. GCP: VPC là toàn cầu, subnet theo region, <b>firewall rule</b> gắn theo network tag/service account (stateful),
          Cloud NAT, Private Google Access thay cho endpoint S3. Azure: VNet, subnet, <b>NSG</b> (stateful, gắn vào subnet hoặc NIC), NAT Gateway,
          Private Endpoint / Service Endpoint.
        </p>
      ),
      log: log.os('GCP: firewall rule + Cloud NAT · Azure: NSG + NAT Gateway'),
    },
    () => {
      hide();
      s.active = [];
      s.wires = [];
      chk('Tương đương', [
        ['AWS', 'GCP', 'Azure'],
        ['SG (stateful)', 'Firewall rule', 'NSG'],
        ['NAT gateway', 'Cloud NAT', 'NAT Gateway'],
        ['Gateway endpoint', 'Private Google Access', 'Service Endpoint'],
      ]);
    },
  );
  r.step(
    {
      title: 'Tổng kết: route quyết định đường, SG/NACL quyết định cửa',
      note: (
        <>
          <p>
            Public/private do route table quyết định. Chỉ ALB và NAT ở subnet public; app và DB không có IP public. SG nhớ trạng thái và nên tham
            chiếu theo nhóm; NACL không nhớ trạng thái nên luôn cần luật cổng ephemeral. Timeout = gói bị bỏ ở đâu đó trên đường; Flow Logs và
            Reachability Analyzer chỉ ra chỗ.
          </p>
          <p>
            Thử đổi Inputs: chọn luồng <b>vào / tới DB / ra Internet</b>, bật từng <b>lỗi cấu hình</b> để xem gói chết ở đâu và lỗi nào không ảnh
            hưởng luồng nào.
          </p>
        </>
      ),
      log: log.ok('route = đường · SG/NACL = cửa'),
    },
    () => {
      s.active = [];
      s.bad = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const bad = (id: string) => s.bad.includes(id);
  const w = (id: string) => s.wires.includes(id);
  const tone = (id: string, t: Tone): Tone => (bad(id) ? 'danger' : t);
  const Sub = ({ x, y, title, id, t }: { x: number; y: number; title: string; id: string; t: Tone }) => (
    <Box x={x} y={y} w={id.endsWith('B') ? 356 : 360} h={90} title={title} tone={tone(id, t)} dashed active={on(id)} />
  );
  return (
    <Stage label="VPC trên cloud">
      <Box x={200} y={8} w={752} h={330} title="VPC 10.0.0.0/16 · ap-southeast-1" tone="net" dashed active={on('vpc')} />

      <Sub x={212} y={40} title="public-a · 10.0.1.0/24" id="pubA" t="net" />
      <Sub x={584} y={40} title="public-b · 10.0.2.0/24" id="pubB" t="net" />
      <Sub x={212} y={138} title="app-a · 10.0.11.0/24" id="appA" t="app" />
      <Sub x={584} y={138} title="app-b · 10.0.12.0/24" id="appB" t="app" />
      <Sub x={212} y={236} title="data-a · 10.0.21.0/24" id="dataA" t="dns" />
      <Sub x={584} y={236} title="data-b · 10.0.22.0/24" id="dataB" t="dns" />

      <Wire from={[120, 58]} to={[134, 82]} tone="net" active={w('user')} />
      <Wire from={[192, 88]} to={[212, 88]} tone="net" active={w('igw') || w('nat-igw')} />
      <Wire from={[150, 102]} to={[100, 140]} tone="net" active={w('stripe')} />
      <Wire from={[397, 120]} to={[340, 170]} tone="app" active={w('alb-app')} />
      <Wire from={[279, 170]} to={[279, 120]} tone="net" active={w('app-nat')} arrow={w('app-nat') ? 'end' : 'none'} />
      <Wire from={[279, 218]} to={[279, 268]} tone="dns" active={w('app-pg')} />
      <Wire from={[350, 218]} to={[397, 268]} tone="dns" active={w('app-redis')} />
      <Wire from={[224, 200]} to={[192, 278]} tone="ok" active={w('vpce')} />
      <Wire from={[134, 278]} to={[120, 278]} tone="ok" active={w('vpce')} />
      <Wire from={[279, 316]} to={[671, 316]} bend={14} tone="dns" dashed active={w('repl')} />

      <Box x={8} y={30} w={112} h={56} title="Khách" sub={USER} tone="app" active={on('user')} />
      <Box x={8} y={140} w={112} h={56} title="Stripe" sub="API ngoài" tone="app" active={on('stripe')} />
      <Box x={8} y={250} w={112} h={56} title="S3" sub="ảnh sản phẩm" tone="ok" active={on('s3')} />
      <Box x={134} y={62} w={58} h={40} title="IGW" tone="net" active={on('igw')} />
      <Box x={134} y={258} w={58} h={40} title="VPCE" tone="ok" active={on('vpce')} />

      <Box x={224} y={72} w={110} h={48} title="NAT GW" sub={NAT} tone="net" active={on('nat')} />
      <Box x={342} y={72} w={110} h={48} title="ALB" sub={ALB} tone={tone('alb', 'app')} active={on('alb')} />
      <Box x={596} y={72} w={110} h={48} title="ALB" sub="10.0.2.31" tone="app" active={on('albB')} />
      <Box x={224} y={170} w={150} h={48} title="api-1" sub={API} tone={tone('api1', 'app')} active={on('api1')} />
      <Box x={596} y={170} w={150} h={48} title="api-2" sub="10.0.12.23" tone="app" active={on('api2')} />
      <Box x={224} y={268} w={110} h={48} title="Postgres" sub={PG} tone={tone('pg', 'dns')} active={on('pg')} />
      <Box x={342} y={268} w={110} h={48} title="Redis" sub={REDIS} tone="dns" active={on('redis')} />
      <Box x={596} y={268} w={150} h={48} title="PG standby" sub="10.0.22.40" tone="dns" active={on('pgB')} />
      <Label x={764} y={300} size={12} tone="muted">
        đồng bộ từ AZ a
      </Label>

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}

      <Html x={8} y={346} w={540} h={186}>
        <MiniTable title={s.check.title} tone={s.check.tone} head={['Luật / mục', 'Nội dung', 'Kết quả']} rows={s.check.rows} highlight={s.check.hl} />
      </Html>
      <Html x={560} y={346} w={392} h={186}>
        <MiniTable title={s.hdr.title} tone="kernel" head={['Trường', 'Giá trị']} rows={s.hdr.rows} highlight={s.hdr.hl} empty="(chưa có gói)" />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu VPC?</h2>
      <p>
        Khi deploy lên cloud, mạng không còn là "cắm dây là chạy". Ba lỗi phổ biến nhất khi đưa một API lên AWS đều là lỗi mạng: app không kết nối
        được DB (SG sai), app không gọi được API bên ngoài (thiếu route NAT), và ALB báo target unhealthy dù app chạy tốt (NACL chặn chiều về).
        Thêm vào đó là hoá đơn NAT bất ngờ và database lỡ có IP public.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Thành phần</th>
            <th>Vai trò</th>
            <th>Ghi nhớ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>VPC</td>
            <td>Mạng riêng ảo, một dải CIDR (vd 10.0.0.0/16)</td>
            <td>Chọn dải không trùng mạng khác nếu sau này peering/VPN</td>
          </tr>
          <tr>
            <td>Subnet</td>
            <td>Một phần dải, nằm trong đúng một AZ</td>
            <td>AWS giữ 5 địa chỉ mỗi subnet (/24 dùng được 251)</td>
          </tr>
          <tr>
            <td>Route table</td>
            <td>Quyết định gói đi đâu; khớp tiền tố dài nhất</td>
            <td>Có route 0.0.0.0/0 → IGW thì là subnet public</td>
          </tr>
          <tr>
            <td>Internet gateway</td>
            <td>Cửa ra vào Internet, dịch 1:1 IP public ↔ IP riêng</td>
            <td>Máy cần IP public (hoặc EIP) mới dùng được trực tiếp</td>
          </tr>
          <tr>
            <td>NAT gateway</td>
            <td>Cho máy private đi ra, chặn chiều vào</td>
            <td>Đặt ở subnet public; tính phí theo GB; idle timeout 350s</td>
          </tr>
          <tr>
            <td>Security Group</td>
            <td>Tường lửa stateful ở từng interface</td>
            <td>Chỉ có allow; nguồn có thể là SG khác</td>
          </tr>
          <tr>
            <td>Network ACL</td>
            <td>Tường lửa stateless ở subnet</td>
            <td>Có deny, xét theo số; cần luật cổng 1024–65535 chiều về</td>
          </tr>
          <tr>
            <td>VPC endpoint</td>
            <td>Tới dịch vụ AWS mà không qua Internet/NAT</td>
            <td>Gateway (S3, DynamoDB) miễn phí; Interface tính theo giờ + GB</td>
          </tr>
        </tbody>
      </table>

      <h2>Ba luồng gói tin</h2>
      <ul>
        <li>
          <b>Vào</b>: Khách → IGW (dịch đích) → NACL public → SG ALB → ALB mở kết nối mới → route local → NACL app → SG app (nguồn sg-alb) → api.
          Chiều về cần NACL cho cổng tạm của ALB.
        </li>
        <li>
          <b>Tới DB</b>: api → route local → NACL app ra → NACL data vào → SG db (nguồn sg-app). SYN-ACK cần NACL app vào cổng tạm.
        </li>
        <li>
          <b>Ra Internet</b>: api → route private 0.0.0.0/0 → NAT (SNAT) → route public → IGW (đổi sang EIP) → đích. S3 đi qua gateway endpoint
          nhờ prefix list cụ thể hơn.
        </li>
      </ul>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Subnet public vì máy có IP public."</b> Ngược lại: subnet public vì route table có IGW. Máy có IP public trong subnet private vẫn không
          ra vào Internet được.
        </li>
        <li>
          <b>SG theo CIDR</b>: dải đổi, thêm subnet, autoscaling sang AZ mới là luật lệch. Dùng tham chiếu nhóm.
        </li>
        <li>
          <b>Quên cổng ephemeral ở NACL</b>: kết nối "đi được mà không về", triệu chứng là timeout và target unhealthy.
        </li>
        <li>
          <b>Timeout vs refused</b>: SG/NACL/route bỏ gói âm thầm nên client thấy timeout. "Connection refused" nghĩa là gói đã tới máy nhưng không
          có tiến trình nghe cổng đó.
        </li>
        <li>
          <b>DB publicly accessible</b> "để tiện debug": bị quét và dò mật khẩu trong vài giờ. Dùng SSM port forwarding.
        </li>
        <li>
          <b>Hoá đơn NAT</b>: kéo image, đẩy log, upload S3 qua NAT tốn $0,045/GB. Thêm gateway endpoint S3 và interface endpoint ECR.
        </li>
        <li>
          <b>Một NAT cho nhiều AZ</b>: phí cross-AZ và điểm hỏng chung.
        </li>
      </ul>

      <h2>Liên hệ thực tế: lệnh để tự kiểm chứng</h2>
      <pre>
        <code>{`aws ec2 describe-route-tables --filters Name=association.subnet-id,Values=subnet-0app
aws ec2 describe-security-groups --group-ids sg-0db --query 'SecurityGroups[].IpPermissions'
aws ec2 describe-network-acls --filters Name=association.subnet-id,Values=subnet-0app
# Flow Logs (CloudWatch Logs Insights): gói bị từ chối tới DB
fields @timestamp, srcAddr, dstAddr, srcPort, dstPort, action
| filter dstPort = 5432 and action = "REJECT" | sort @timestamp desc | limit 20
# Trên instance: IP, route, thử cổng
ip -br addr; ip route; nc -vz -w 3 10.0.21.40 5432
curl -s https://checkip.amazonaws.com   # IP public mà bên ngoài thấy (EIP của NAT)`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/subnet">subnet và CIDR</a>, <a href="#/lesson/routing">định tuyến</a>, <a href="#/lesson/nat">NAT</a>,{' '}
        <a href="#/lesson/load-balancing">cân bằng tải</a>, <a href="#/lesson/terraform">Terraform</a>,{' '}
        <a href="#/lesson/dns-in-production">DNS khi chạy production</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cloud-vpc',
  section: 'net',
  order: 127,
  stage: 2,
  level: 'Middle',
  title: 'Mạng trên cloud: VPC',
  short: 'Subnet, security group, NAT gateway',
  summary:
    'Dựng mạng cho một ứng dụng trên cloud: VPC, subnet public/private, route table, security group vs network ACL, NAT gateway và vì sao DB không bao giờ ra Internet.',
  code: [{ name: 'main.tf', lang: 'text', source: TF, caption: 'Terraform (AWS): VPC, subnet, route, NAT, endpoint, SG, NACL, RDS' }],
  inputs: [
    {
      key: 'flow',
      label: 'Luồng đi',
      type: 'select',
      options: [
        { value: 'in', label: 'Khách vào: Internet → ALB → app' },
        { value: 'db', label: 'App tới Postgres / Redis' },
        { value: 'out', label: 'App ra Internet và S3' },
      ],
    },
    {
      key: 'fault',
      label: 'Lỗi cấu hình',
      type: 'select',
      options: [
        { value: 'none', label: 'Không có' },
        { value: 'sg', label: 'SG của DB thiếu rule từ app' },
        { value: 'nacl', label: 'NACL chặn cổng ephemeral' },
        { value: 'noroute', label: 'Thiếu route 0.0.0.0/0 → NAT' },
      ],
    },
  ],
  defaults: { flow: 'in', fault: 'none' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'VPC, subnet public, IGW, NAT' },
    { tone: 'app', label: 'Khách, ALB, API' },
    { tone: 'dns', label: 'Tầng data (Postgres, Redis)' },
    { tone: 'ok', label: 'Cho qua / endpoint S3' },
    { tone: 'danger', label: 'Bị chặn / cấu hình lỗi' },
  ],
};

export default lesson;
