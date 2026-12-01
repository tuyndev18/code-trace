import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scn = 'first' | 'change' | 'drift' | 'concurrent';
type Where = 'a' | 'b' | 'state' | 'lock' | 'console' | 'aws0' | 'aws1' | 'aws2';
type ResSt = 'none' | 'ok' | 'drift' | 'busy' | 'gone';

interface Res {
  title: string;
  sub: string;
  lines: [string, Tone][];
  st: ResSt;
}
interface Tbl {
  title: string;
  rows: string[][];
  hl: number[];
}
interface S {
  code: Tbl;
  plan: Tbl;
  state: Tbl;
  lock: [string, Tone];
  aws: Res[];
  actA: [string, Tone];
  actB: [string, Tone];
  actC: [string, Tone];
  hl: string[];
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
}

const MAIN = `terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
  backend "s3" {                              # state dùng chung, không nằm trên laptop
    bucket         = "shop-tfstate"
    key            = "prod/terraform.tfstate"
    region         = "ap-southeast-1"
    encrypt        = true
    dynamodb_table = "terraform-locks"        # khoá: mỗi lúc chỉ một người apply
  }
}

provider "aws" { region = "ap-southeast-1" }

resource "aws_security_group" "web" {
  name = "web-sg"
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_s3_bucket" "assets" {
  bucket = "shop-assets-prod"                 # đổi tên = xoá bucket cũ, tạo bucket mới!
  lifecycle { prevent_destroy = true }
}

resource "aws_instance" "web" {
  ami                    = "ami-0abc1111"     # đổi AMI → phải tạo máy mới (replace)
  instance_type          = "t3.micro"         # đổi loại máy → sửa tại chỗ (update)
  vpc_security_group_ids = [aws_security_group.web.id]   # phụ thuộc → tạo SG trước
  tags = { Name = "web-prod" }
}
`;

const TERM = `terraform init                     # tải provider, cấu hình backend S3
terraform fmt -check && terraform validate
terraform plan -out=tfplan         # so code ↔ state ↔ thực tế trên cloud
terraform apply tfplan             # áp ĐÚNG plan đã được duyệt
terraform state list
terraform state show aws_instance.web
terraform plan -refresh-only       # chỉ xem drift, không đề xuất sửa
terraform apply -refresh-only      # ghi thực tế vào state (không sửa cloud)
terraform plan -detailed-exitcode  # exit 2 = có thay đổi/drift (dùng trong CI)
terraform import aws_s3_bucket.assets shop-assets-prod
terraform force-unlock 7f3a9c1e    # chỉ khi CHẮC CHẮN không ai đang chạy
`;

const STATE = `{
  "version": 4,
  "serial": 8,                       // tăng mỗi lần ghi state
  "lineage": "5c1e2a7b-…",           // định danh "dòng đời" của state này
  "resources": [
    {
      "type": "aws_instance",
      "name": "web",                 // địa chỉ trong code: aws_instance.web
      "instances": [{
        "attributes": {
          "id": "i-07f3e9d2",         // ID thật trên AWS
          "instance_type": "t3.micro",
          "vpc_security_group_ids": ["sg-0a1b2c"]
        }
      }]
    }
  ]
  // Mọi thuộc tính đều ở dạng RÕ, kể cả password của RDS,
  // private key của tls_private_key... → state là dữ liệu nhạy cảm.
}
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const M = (a: string, b?: string) => `main.tf:${ln(MAIN, a)}${b ? `-${ln(MAIN, b)}` : ''}`;
const T = (a: string, b?: string) => `terminal.sh:${ln(TERM, a)}${b ? `-${ln(TERM, b)}` : ''}`;
const J = (a: string, b?: string) => `state.json:${ln(STATE, a)}${b ? `-${ln(STATE, b)}` : ''}`;

const ADDR = ['aws_security_group.web', 'aws_s3_bucket.assets', 'aws_instance.web'];

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.scenario ?? 'first');
  const scn: Scn = (['first', 'change', 'drift', 'concurrent'].includes(raw) ? raw : 'first') as Scn;
  const fresh = scn === 'first';

  const res = (i: number, st: ResSt): Res => {
    const base: Res[] = [
      { title: ADDR[0], sub: 'sg-0a1b2c', lines: [['ingress 443 ← 0.0.0.0/0', 'net']], st },
      { title: ADDR[1], sub: 'shop-assets-prod', lines: [['12.400 file ảnh sản phẩm', 'app']], st },
      { title: ADDR[2], sub: 'i-07f3e9d2', lines: [['t3.micro · ami-0abc1111', 'kernel'], ['sg: sg-0a1b2c', 'muted']], st },
    ];
    if (st === 'none') return { title: ADDR[i], sub: '(chưa tồn tại)', lines: [], st };
    return base[i];
  };
  const stRows = (serial: number) => ({
    title: `S3 prod/terraform.tfstate · serial ${serial}`,
    rows: [
      [ADDR[0], 'sg-0a1b2c'],
      [ADDR[1], 'shop-assets-prod'],
      [ADDR[2], 'i-07f3e9d2'],
    ],
    hl: [],
  });

  const r = recorder<S>({
    code: {
      title: 'main.tf (trạng thái mong muốn)',
      rows: [
        [ADDR[0], 'ingress 443'],
        [ADDR[1], 'shop-assets-prod'],
        [ADDR[2], 't3.micro · ami-0abc1111'],
      ],
      hl: [],
    },
    plan: { title: 'terraform plan', rows: [], hl: [] },
    state: fresh ? { title: 'S3 prod/terraform.tfstate (chưa có)', rows: [], hl: [] } : stRows(7),
    lock: ['khoá trống', 'ok'],
    aws: [0, 1, 2].map((i) => res(i, fresh ? 'none' : 'ok')),
    actA: ['', 'muted'],
    actB: ['', 'muted'],
    actC: ['', 'muted'],
    hl: [],
    pkt: null,
  });
  const s = r.state;
  const lockOn = (who: string) => {
    s.lock = [`LOCKED · ${who} · ID 7f3a9c1e`, 'danger'];
  };

  /* ---------- Mở đầu ---------- */
  r.step(
    {
      title: 'Hạ tầng bằng click chuột thì sao?',
      note: (
        <>
          <p>
            Tạo VM, security group, bucket bằng giao diện web (click-ops) thì nhanh lúc đầu, nhưng: không ai nhớ đã bấm gì, không review được, môi
            trường staging và prod lệch nhau dần, dựng lại sau sự cố mất cả ngày.
          </p>
          <p>
            <b>Infrastructure as Code</b>: mô tả hạ tầng <b>mong muốn</b> bằng file text, lưu trong Git, review qua pull request. Terraform đọc
            file đó, so với thực tế, và gọi API của cloud để biến thực tế thành giống file. Bạn khai báo <i>cái gì</i>, Terraform lo <i>làm thế
            nào</i>.
          </p>
          <p className="muted">
            Kịch bản: {fresh ? 'apply lần đầu' : scn === 'change' ? 'thay đổi code' : scn === 'drift' ? 'ai đó sửa tay trên console' : 'hai người apply cùng lúc'}.
          </p>
        </>
      ),
      code: M('resource "aws_security_group"', 'tags = { Name'),
      log: log.app('main.tf: 3 resource'),
    },
    () => {
      s.code.hl = [0, 1, 2];
      s.hl = ['code'];
      s.actA = ['laptop / CI có terraform', 'muted'];
    },
  );
  r.step(
    {
      title: 'Resource, provider và đồ thị phụ thuộc',
      note: (
        <>
          <p>
            Mỗi khối <code>resource "loại" "tên"</code> là một thứ trên cloud. <code>aws_instance.web</code> là <b>địa chỉ</b> của nó trong code.
            Provider <code>hashicorp/aws</code> là plugin biết gọi API AWS cho từng loại resource.
          </p>
          <p>
            <code>vpc_security_group_ids = [aws_security_group.web.id]</code> là một tham chiếu: Terraform suy ra máy ảo <b>phụ thuộc</b> security
            group, nên phải tạo SG trước, lấy ID thật, rồi mới tạo máy. Những resource không phụ thuộc nhau (SG và bucket) được tạo song song.
          </p>
        </>
      ),
      code: M('vpc_security_group_ids'),
      log: log.os('graph: aws_instance.web → aws_security_group.web'),
    },
    () => {
      s.code.hl = [0, 2];
    },
  );

  /* ================= first ================= */
  if (scn === 'first') {
    r.step(
      {
        title: 'terraform init: provider + backend',
        note: (
          <>
            <p>
              <code>init</code> tải plugin provider đúng version (ghi vào <code>.terraform.lock.hcl</code>, nên commit file này) và cấu hình{' '}
              <b>backend</b>: state sẽ được lưu ở S3 bucket <code>shop-tfstate</code>, khoá bằng bảng DynamoDB. Chưa có state nào.
            </p>
          </>
        ),
        code: M('backend "s3"', 'dynamodb_table'),
        log: log.app('Terraform has been successfully initialized!'),
      },
      () => {
        s.hl = ['a', 'state'];
        s.actA = ['terraform init', 'app'];
        s.code.hl = [];
      },
    );
    r.step(
      {
        title: 'terraform plan: so code với state (đang trống)',
        note: (
          <>
            <p>
              Plan làm ba việc: đọc <b>code</b> (mong muốn), đọc <b>state</b> (Terraform đã tạo gì), <b>refresh</b> (hỏi cloud thực tế từng
              resource trong state đang ra sao). Rồi tính diff. State trống nên cả ba resource đều là <code>+ create</code>.
            </p>
            <p>
              Plan <b>không sửa gì</b>. Nó là thứ để người khác review trong pull request: đọc plan cẩn thận là kỹ năng quan trọng nhất khi dùng
              Terraform.
            </p>
          </>
        ),
        code: T('terraform plan -out=tfplan'),
        log: log.app('Plan: 3 to add, 0 to change, 0 to destroy.'),
      },
      () => {
        s.hl = ['a', 'plan'];
        s.actA = ['terraform plan -out=tfplan', 'app'];
        s.plan = {
          title: 'Plan: 3 to add, 0 to change, 0 to destroy',
          rows: [
            ['+', ADDR[0], 'create'],
            ['+', ADDR[1], 'create'],
            ['+', ADDR[2], 'create (id: known after apply)'],
          ],
          hl: [0, 1, 2],
        };
      },
    );
    r.step(
      {
        title: 'apply: lấy khoá trước đã',
        note: (
          <p>
            <code>terraform apply tfplan</code> trước tiên ghi một item vào bảng DynamoDB (PutItem có điều kiện "chưa tồn tại"). Ai chạy apply/plan
            khác lúc này sẽ bị từ chối. Xem kịch bản "apply đồng thời" để thấy vì sao khoá quan trọng.
          </p>
        ),
        code: T('terraform apply tfplan'),
        log: log.os('Acquiring state lock. This may take a few moments...'),
      },
      () => {
        lockOn('bạn');
        s.hl = ['a', 'lock'];
        s.actA = ['terraform apply tfplan', 'app'];
        s.pkt = { key: 'lk', at: 'lock', layers: [{ text: 'PutItem lock', tone: 'kernel' }] };
      },
    );
    r.step(
      {
        title: 'Song song: tạo security group và bucket',
        note: (
          <p>
            Hai resource không phụ thuộc nhau nên được tạo cùng lúc (mặc định tối đa 10 thao tác song song). Provider gọi{' '}
            <code>CreateSecurityGroup</code>, <code>CreateBucket</code>. AWS trả về ID thật: <code>sg-0a1b2c</code>.
          </p>
        ),
        log: [log.net('aws_security_group.web: Creating...'), log.net('aws_s3_bucket.assets: Creating...')],
      },
      () => {
        s.aws[0] = { ...res(0, 'ok'), st: 'busy' };
        s.aws[1] = { ...res(1, 'ok'), st: 'busy', lines: [['bucket rỗng', 'muted']] };
        s.hl = ['aws0', 'aws1'];
        s.pkt = { key: 'api', at: 'aws0', layers: [{ text: 'CreateSecurityGroup', tone: 'net' }] };
        s.plan.hl = [0, 1];
      },
    );
    r.step(
      {
        title: 'Ghi ID thật vào state ngay khi có',
        note: (
          <>
            <p>
              Mỗi resource tạo xong, Terraform ghi vào state: <b>địa chỉ trong code ↔ ID thật trên cloud</b>, cùng mọi thuộc tính. Đây là "trí nhớ"
              của Terraform. Không có dòng này, lần sau Terraform sẽ không biết <code>sg-0a1b2c</code> là của nó và sẽ tạo thêm một SG nữa.
            </p>
          </>
        ),
        code: J('"type": "aws_instance"', '"id": "i-07f3e9d2"'),
        log: [log.ok('aws_security_group.web: Creation complete [id=sg-0a1b2c]'), log.ok('aws_s3_bucket.assets: Creation complete')],
      },
      () => {
        s.aws[0] = res(0, 'ok');
        s.aws[1] = { ...res(1, 'ok'), lines: [['bucket rỗng', 'muted']] };
        s.state = { title: 'S3 prod/terraform.tfstate (đang ghi)', rows: [[ADDR[0], 'sg-0a1b2c'], [ADDR[1], 'shop-assets-prod']], hl: [0, 1] };
        s.hl = ['state'];
        s.pkt = { key: 'api', at: 'state', layers: [{ text: 'ghi state', tone: 'dns' }] };
      },
    );
    r.step(
      {
        title: 'Tạo máy ảo, dùng ID của security group',
        note: (
          <p>
            Giờ mới tới <code>aws_instance.web</code>: Terraform thay <code>aws_security_group.web.id</code> bằng <code>sg-0a1b2c</code> và gọi{' '}
            <code>RunInstances</code>. Provider còn <b>chờ</b> máy chuyển sang trạng thái running mới báo xong. Có ID <code>i-07f3e9d2</code>.
          </p>
        ),
        log: [log.net('aws_instance.web: Creating...'), log.ok('aws_instance.web: Creation complete after 32s [id=i-07f3e9d2]')],
      },
      () => {
        s.aws[2] = res(2, 'ok');
        s.hl = ['aws2'];
        s.pkt = { key: 'api', at: 'aws2', layers: [{ text: 'RunInstances', tone: 'net' }] };
        s.plan.hl = [2];
        s.state.rows.push([ADDR[2], 'i-07f3e9d2']);
        s.state.hl = [2];
      },
    );
    r.step(
      {
        title: 'Lưu state lên S3, nhả khoá',
        note: (
          <p>
            State hoàn chỉnh được ghi lên S3 (serial 1), và item khoá trong DynamoDB bị xoá. Bật <b>versioning</b> cho bucket state: lỡ state hỏng
            thì quay về bản trước được.
          </p>
        ),
        log: [log.ok('Apply complete! Resources: 3 added, 0 changed, 0 destroyed.'), log.os('Releasing state lock.')],
      },
      () => {
        s.state = { ...stRows(1), hl: [] };
        s.lock = ['khoá trống', 'ok'];
        s.hl = ['state', 'lock'];
        s.pkt = { key: 'lk', at: 'lock', layers: [{ text: 'DeleteItem lock', tone: 'ok' }] };
        s.actA = ['apply xong', 'ok'];
        s.plan = { title: 'Plan đã áp dụng', rows: s.plan.rows, hl: [] };
      },
    );
    r.step(
      {
        title: 'Plan lại lần nữa: No changes',
        note: (
          <p>
            Chạy <code>terraform plan</code> lần nữa: code = state = thực tế, nên <b>không có gì để làm</b>. Đây là tính <b>idempotent</b>: chạy bao
            nhiêu lần cũng ra cùng kết quả, khác hẳn một script bash <code>aws ec2 run-instances</code> chạy hai lần là có hai máy.
          </p>
        ),
        code: T('terraform plan -out=tfplan'),
        log: log.ok('No changes. Your infrastructure matches the configuration.'),
      },
      () => {
        s.plan = { title: 'Plan: No changes', rows: [], hl: [] };
        s.hl = ['plan'];
        s.pkt = null;
        s.actA = ['terraform plan → No changes', 'ok'];
      },
    );
    r.step(
      {
        title: 'State là dữ liệu nhạy cảm',
        note: (
          <>
            <p>
              Mở state ra: mọi thuộc tính ở dạng rõ, kể cả mật khẩu database, private key mà resource sinh ra. Vì vậy:
            </p>
            <ul>
              <li>
                <b>Không bao giờ commit <code>terraform.tfstate</code> vào Git</b> (thêm vào <code>.gitignore</code>).
              </li>
              <li>Backend S3 bật mã hoá, versioning, chặn public access, chỉ role CI và vài người được đọc.</li>
              <li>
                Đánh dấu biến <code>sensitive = true</code> chỉ che trên màn hình, <b>không</b> che trong state.
              </li>
            </ul>
          </>
        ),
        code: J('Mọi thuộc tính', 'private key'),
        log: log.warn('terraform.tfstate chứa secret dạng rõ'),
      },
      () => {
        s.state.title = 'S3 terraform.tfstate · mã hoá · versioning';
        s.state.hl = [0, 1, 2];
        s.hl = ['state'];
      },
    );
  }

  /* ================= change ================= */
  if (scn === 'change') {
    r.step(
      {
        title: 'Trạng thái hiện tại: code = state = thực tế',
        note: (
          <p>
            Hệ thống đang chạy, state ở serial 7. Giờ có ba yêu cầu thay đổi, mỗi cái cho ra một loại diff khác nhau trong plan: sửa tại chỗ (
            <code>~</code>), thay mới (<code>-/+</code>), và một cái suýt làm mất dữ liệu.
          </p>
        ),
        log: log.ok('state serial 7 · 3 resource'),
      },
      () => {
        s.hl = ['state'];
        s.actA = ['nhánh feature/bigger-web', 'app'];
      },
    );
    r.step(
      {
        title: 'Đổi instance_type: plan báo "~ update in-place"',
        note: (
          <>
            <p>
              Sửa <code>t3.micro</code> thành <code>t3.small</code>. Provider biết AWS cho phép đổi loại máy trên chính máy đó (dừng máy, đổi,
              chạy lại), nên plan là <code>~ update in-place</code>: ID giữ nguyên.
            </p>
            <p className="muted">"In-place" không có nghĩa là không downtime: máy vẫn bị stop/start. Plan chỉ nói về ID, không nói về gián đoạn.</p>
          </>
        ),
        code: M('instance_type          = "t3.micro"'),
        log: log.app('Plan: 0 to add, 1 to change, 0 to destroy.'),
      },
      () => {
        s.code.rows[2] = [ADDR[2], 't3.small · ami-0abc1111'];
        s.code.hl = [2];
        s.plan = { title: 'Plan: 0 to add, 1 to change, 0 to destroy', rows: [['~', ADDR[2], 'instance_type: t3.micro → t3.small']], hl: [0] };
        s.hl = ['code', 'plan'];
      },
    );
    r.step(
      {
        title: 'apply: ModifyInstanceAttribute, ID giữ nguyên',
        note: (
          <p>
            Lấy khoá, gọi API sửa thuộc tính, cập nhật state (serial 8), nhả khoá. <code>i-07f3e9d2</code> vẫn là <code>i-07f3e9d2</code>.
          </p>
        ),
        log: log.ok('aws_instance.web: Modifications complete after 48s [id=i-07f3e9d2]'),
      },
      () => {
        s.aws[2] = { ...res(2, 'ok'), lines: [['t3.small · ami-0abc1111', 'kernel'], ['sg: sg-0a1b2c', 'muted']] };
        s.hl = ['aws2', 'state'];
        s.pkt = { key: 'api', at: 'aws2', layers: [{ text: 'ModifyInstance', tone: 'net' }] };
        s.state = { ...stRows(8), hl: [2] };
        s.code.hl = [];
      },
    );
    r.step(
      {
        title: 'Đổi AMI: "-/+ must be replaced"',
        note: (
          <>
            <p>
              Image mới <code>ami-0abc2222</code>. AMI là thuộc tính <b>ForceNew</b>: không thể đổi trên máy đang có, chỉ có thể xoá máy cũ và tạo
              máy mới. Plan hiện <code>-/+ destroy and then create replacement</code>, kèm chú thích <code># forces replacement</code> ở đúng dòng
              gây ra.
            </p>
            <p>
              Mặc định Terraform <b>xoá trước, tạo sau</b>: có một khoảng không có máy nào. Với tài nguyên đang phục vụ, dùng{' '}
              <code>lifecycle {'{ create_before_destroy = true }'}</code>, hoặc tốt hơn là chạy máy sau Auto Scaling Group / Kubernetes để thay dần.
            </p>
          </>
        ),
        code: M('ami                    = "ami-0abc1111"'),
        log: log.warn('Plan: 1 to add, 0 to change, 1 to destroy. (ami forces replacement)'),
      },
      () => {
        s.code.rows[2] = [ADDR[2], 't3.small · ami-0abc2222'];
        s.code.hl = [2];
        s.plan = {
          title: 'Plan: 1 to add, 0 to change, 1 to destroy',
          rows: [['-/+', ADDR[2], 'ami → ami-0abc2222 # forces replacement']],
          hl: [0],
        };
        s.hl = ['code', 'plan'];
        s.pkt = null;
      },
    );
    r.step(
      {
        title: 'apply: máy cũ bị xoá, máy mới có ID mới',
        note: (
          <p>
            <code>TerminateInstances i-07f3e9d2</code>, rồi <code>RunInstances</code> → <code>i-0c11aa77</code>. State cập nhật ID mới. Mọi thứ
            lưu trên đĩa máy cũ (log, file upload để nhầm chỗ) mất theo. Hạ tầng nên được thiết kế để máy là "gia súc" thay được, không phải "thú
            cưng".
          </p>
        ),
        log: [log.warn('aws_instance.web: Destroying... [id=i-07f3e9d2]'), log.ok('aws_instance.web: Creation complete [id=i-0c11aa77]')],
      },
      () => {
        s.aws[2] = { title: ADDR[2], sub: 'i-0c11aa77 (máy mới)', lines: [['t3.small · ami-0abc2222', 'kernel'], ['sg: sg-0a1b2c', 'muted']], st: 'ok' };
        s.state = { ...stRows(9), hl: [2] };
        s.state.rows[2] = [ADDR[2], 'i-0c11aa77'];
        s.hl = ['aws2', 'state'];
        s.pkt = { key: 'api', at: 'aws2', layers: [{ text: 'Terminate + Run', tone: 'danger' }] };
        s.code.hl = [];
      },
    );
    r.step(
      {
        title: 'Đổi tên bucket: plan bị chặn bởi prevent_destroy',
        note: (
          <>
            <p>
              Ai đó "dọn dẹp" tên: <code>shop-assets-prod</code> → <code>shop-assets-production</code>. Tên bucket cũng là ForceNew: plan muốn{' '}
              <b>xoá bucket cũ chứa 12.400 ảnh</b> rồi tạo bucket rỗng. Nhờ <code>prevent_destroy = true</code>, Terraform từ chối lập plan:{' '}
              <code>Instance cannot be destroyed</code>.
            </p>
            <p>
              Bài học: luôn đọc dòng <code>-/+</code> và <code>-</code> trong plan; đặt <code>prevent_destroy</code> cho tài nguyên chứa dữ liệu
              (DB, bucket). Muốn đổi <i>địa chỉ trong code</i> (đổi tên resource, chuyển vào module) mà không đụng cloud thì dùng khối{' '}
              <code>moved</code>, không phải đổi tên vật lý.
            </p>
          </>
        ),
        code: M('bucket = "shop-assets-prod"', 'prevent_destroy'),
        log: log.warn('Error: Instance cannot be destroyed (lifecycle.prevent_destroy)'),
      },
      () => {
        s.code.rows[1] = [ADDR[1], 'shop-assets-production'];
        s.code.hl = [1];
        s.plan = {
          title: 'Plan: LỖI, bị prevent_destroy chặn',
          rows: [['-/+', ADDR[1], 'bucket → shop-assets-production # forces replacement']],
          hl: [0],
        };
        s.aws[1] = { ...res(1, 'ok'), st: 'drift', lines: [['12.400 file: suýt bị xoá', 'danger']] };
        s.hl = ['plan', 'aws1'];
        s.pkt = null;
      },
    );
    r.step(
      {
        title: 'Plan trong pull request: người review đọc gì?',
        note: (
          <>
            <p>
              Quy trình nhóm: mở PR sửa <code>.tf</code> → CI chạy <code>fmt</code>, <code>validate</code>, <code>plan</code> và đăng plan vào
              PR → người review đọc <b>dòng tổng kết</b> và mọi <code>-</code> / <code>-/+</code> → merge → CI <code>apply</code> đúng plan đã lưu.
              Không ai apply prod từ laptop.
            </p>
          </>
        ),
        code: T('terraform fmt -check', 'terraform apply tfplan'),
        log: log.app('PR #212: Plan: 0 to add, 1 to change, 0 to destroy ✓ approved'),
      },
      () => {
        s.code.rows[1] = [ADDR[1], 'shop-assets-prod'];
        s.code.hl = [];
        s.aws[1] = res(1, 'ok');
        s.plan = { title: 'Plan cho PR #212 (đã duyệt)', rows: [['~', ADDR[2], 'tags.Owner: + "team-web"']], hl: [0] };
        s.hl = ['plan'];
        s.actA = ['CI: plan → review → apply', 'ok'];
      },
    );
  }

  /* ================= drift ================= */
  if (scn === 'drift') {
    r.step(
      {
        title: 'Hệ thống đồng bộ: code = state = thực tế',
        note: <p>State serial 7 khớp hoàn toàn với AWS. Rồi 2 giờ sáng có sự cố...</p>,
        log: log.ok('state serial 7 · No changes'),
      },
      () => {
        s.hl = ['state'];
      },
    );
    r.step(
      {
        title: '2 giờ sáng: sửa tay trên AWS Console',
        note: (
          <>
            <p>
              On-call vào Console, (1) mở cổng 22 từ <code>0.0.0.0/0</code> trên security group để SSH vào debug, (2) nâng máy lên{' '}
              <code>t3.large</code> cho đỡ tải. Sự cố qua, mọi người đi ngủ. Không ai sửa code.
            </p>
            <p>Thực tế trên cloud giờ đã khác code và khác state. Đây là <b>drift</b>.</p>
          </>
        ),
        log: [log.warn('Console: AuthorizeSecurityGroupIngress 22 ← 0.0.0.0/0'), log.warn('Console: ModifyInstanceAttribute t3.large')],
      },
      () => {
        s.actC = ['mở cổng 22, đổi t3.large', 'danger'];
        s.aws[0] = { ...res(0, 'ok'), st: 'drift', lines: [['ingress 443 ← 0.0.0.0/0', 'net'], ['ingress 22 ← 0.0.0.0/0 (tay)', 'danger']] };
        s.aws[2] = { ...res(2, 'ok'), st: 'drift', lines: [['t3.large (tay) · ami-0abc1111', 'danger'], ['sg: sg-0a1b2c', 'muted']] };
        s.hl = ['console', 'aws0', 'aws2'];
        s.pkt = { key: 'cs', at: 'aws0', layers: [{ text: 'sửa tay', tone: 'danger' }] };
      },
    );
    r.step(
      {
        title: 'State không biết gì',
        note: (
          <p>
            State vẫn ghi <code>t3.micro</code> và chỉ một luật 443. Terraform không theo dõi cloud liên tục; nó chỉ biết thực tế khi bạn chạy plan
            (bước refresh). Trong lúc đó, cổng SSH mở ra toàn Internet và không có dòng code nào nói về nó.
          </p>
        ),
        log: log.os('state: instance_type = t3.micro (cũ)'),
      },
      () => {
        s.hl = ['state'];
        s.state.hl = [0, 2];
        s.pkt = null;
      },
    );
    r.step(
      {
        title: 'terraform plan: refresh phát hiện thay đổi',
        note: (
          <>
            <p>
              Sáng hôm sau ai đó chạy plan. Bước refresh gọi <code>DescribeSecurityGroups</code>, <code>DescribeInstances</code> và thấy khác state:
              Terraform in mục <b>"Objects have changed outside of Terraform"</b>.
            </p>
            <p>
              Rồi nó so <b>thực tế mới</b> với <b>code</b>, và đề xuất đưa thực tế về đúng code: xoá luật cổng 22, hạ máy về t3.micro. Code là nguồn
              sự thật.
            </p>
          </>
        ),
        code: T('terraform plan -out=tfplan'),
        log: [log.warn('Note: Objects have changed outside of Terraform'), log.app('Plan: 0 to add, 2 to change, 0 to destroy.')],
      },
      () => {
        s.plan = {
          title: 'Plan: 0 to add, 2 to change (sửa drift)',
          rows: [
            ['~', ADDR[0], '- ingress 22 ← 0.0.0.0/0'],
            ['~', ADDR[2], 'instance_type: t3.large → t3.micro'],
          ],
          hl: [0, 1],
        };
        s.hl = ['a', 'plan', 'aws0', 'aws2'];
        s.actA = ['terraform plan', 'app'];
        s.pkt = { key: 'rf', at: 'aws2', layers: [{ text: 'refresh: Describe*', tone: 'net' }] };
      },
    );
    r.step(
      {
        title: 'Quyết định: hoàn tác, hay đưa vào code?',
        note: (
          <>
            <ul>
              <li>
                <b>Hoàn tác</b>: cổng 22 mở cho cả Internet là lỗ hổng → apply plan này. Đúng cho thay đổi tạm, nguy hiểm.
              </li>
              <li>
                <b>Giữ lại</b>: nếu t3.large thật sự cần → sửa code thành <code>t3.large</code>, mở PR, plan còn 0 thay đổi cho máy.
              </li>
              <li>
                <code>apply -refresh-only</code>: chỉ ghi thực tế vào state, <b>không</b> sửa cloud. Nhưng code vẫn ghi t3.micro, nên plan kế tiếp
                lại đòi hạ máy. Nó không thay được việc sửa code.
              </li>
            </ul>
            <p>Ở đây: đưa t3.large vào code, và xoá cổng 22.</p>
          </>
        ),
        code: T('terraform plan -refresh-only', 'terraform apply -refresh-only'),
        log: log.app('main.tf: instance_type = "t3.large" (PR #219)'),
      },
      () => {
        s.code.rows[2] = [ADDR[2], 't3.large · ami-0abc1111'];
        s.code.hl = [2];
        s.plan = { title: 'Plan sau khi sửa code: 0 to add, 1 to change', rows: [['~', ADDR[0], '- ingress 22 ← 0.0.0.0/0']], hl: [0] };
        s.hl = ['code', 'plan'];
        s.pkt = null;
      },
    );
    r.step(
      {
        title: 'apply: cloud, state, code khớp lại',
        note: (
          <p>
            Apply xoá luật cổng 22 (<code>RevokeSecurityGroupIngress</code>) và ghi state mới (serial 8) với t3.large. Ba nguồn lại thống nhất.
          </p>
        ),
        log: log.ok('Apply complete! Resources: 0 added, 1 changed, 0 destroyed.'),
      },
      () => {
        s.aws[0] = res(0, 'ok');
        s.aws[2] = { ...res(2, 'ok'), lines: [['t3.large · ami-0abc1111', 'kernel'], ['sg: sg-0a1b2c', 'muted']] };
        s.state = { ...stRows(8), hl: [0, 2] };
        s.actC = ['', 'muted'];
        s.hl = ['aws0', 'state'];
        s.pkt = { key: 'api', at: 'aws0', layers: [{ text: 'RevokeIngress', tone: 'net' }] };
        s.code.hl = [];
      },
    );
    r.step(
      {
        title: 'Phát hiện drift chủ động, mỗi đêm',
        note: (
          <>
            <p>
              Đừng đợi tới lần apply sau mới biết. CI chạy <code>terraform plan -detailed-exitcode</code> mỗi đêm: exit 0 là sạch, <b>exit 2</b> là
              có thay đổi → báo vào Slack. Kèm theo:
            </p>
            <ul>
              <li>Quyền Console chỉ đọc cho đa số người; thay đổi khẩn cấp phải được ghi lại và đưa vào code trong ngày.</li>
              <li>
                Thuộc tính do hệ thống khác quản lý (desired_count do autoscaler đổi) thì khai báo <code>lifecycle {'{ ignore_changes = [...] }'}</code>{' '}
                để không bị coi là drift.
              </li>
              <li>Tài nguyên tạo tay từ trước: đưa vào quản lý bằng <code>terraform import</code> (hoặc khối <code>import</code>).</li>
            </ul>
          </>
        ),
        code: T('terraform plan -detailed-exitcode', 'terraform import'),
        log: log.app('nightly drift check: exit 0'),
      },
      () => {
        s.plan = { title: 'Plan: No changes (nightly)', rows: [], hl: [] };
        s.hl = ['plan'];
        s.pkt = null;
        s.actA = ['CI nightly: plan -detailed-exitcode', 'ok'];
      },
    );
  }

  /* ================= concurrent ================= */
  if (scn === 'concurrent') {
    r.step(
      {
        title: 'Hai người, cùng lúc, cùng prod',
        note: (
          <p>
            Bạn đổi máy lên t3.small. Đồng nghiệp B thêm tag cho bucket. Cả hai chạy <code>terraform apply</code> từ máy mình, cách nhau vài giây.
            State ở serial 7.
          </p>
        ),
        log: [log.app('Bạn: terraform apply'), log.app('B: terraform apply')],
      },
      () => {
        s.actA = ['apply: t3.small', 'app'];
        s.actB = ['apply: tag cho bucket', 'app'];
        s.hl = ['a', 'b'];
      },
    );
    r.step(
      {
        title: 'Nếu KHÔNG có khoá: ghi đè state',
        note: (
          <>
            <p>
              Cả hai đọc state serial 7, cả hai gọi API, rồi cả hai ghi state. Người ghi sau <b>đè</b> state của người ghi trước. State mất thông
              tin về thay đổi của bạn; tệ hơn, nếu ai đó vừa <i>tạo</i> resource, state mới không còn nhớ ID của nó: resource "mồ côi", vẫn tốn
              tiền trên cloud, lần plan sau Terraform tạo thêm một cái nữa.
            </p>
            <p className="muted">Đây là lý do state local trên laptop + làm việc nhóm = thảm hoạ.</p>
          </>
        ),
        log: log.warn('không khoá: last write wins → state mất cập nhật'),
      },
      () => {
        s.hl = ['a', 'b', 'state'];
        s.state.title = 'S3 terraform.tfstate · serial 7 (cả hai cùng đọc)';
        s.state.hl = [1, 2];
      },
    );
    r.step(
      {
        title: 'Có khoá: bạn lấy được trước',
        note: (
          <p>
            Thực tế backend có <code>dynamodb_table</code>. Bạn chạy trước vài giây: Terraform ghi item <code>shop-tfstate/prod/terraform.tfstate</code>{' '}
            vào DynamoDB với điều kiện "chưa tồn tại". Thành công: bạn giữ khoá.
          </p>
        ),
        code: M('dynamodb_table'),
        log: log.os('Bạn: Acquiring state lock... OK'),
      },
      () => {
        lockOn('bạn');
        s.state.title = 'S3 prod/terraform.tfstate · serial 7';
        s.state.hl = [];
        s.hl = ['a', 'lock'];
        s.pkt = { key: 'lka', at: 'lock', layers: [{ text: 'PutItem (bạn)', tone: 'kernel' }] };
      },
    );
    r.step(
      {
        title: 'B bị từ chối: Error acquiring the state lock',
        note: (
          <>
            <p>
              B cũng ghi item đó, nhưng điều kiện "chưa tồn tại" sai: DynamoDB từ chối. Terraform của B dừng lại <b>trước khi</b> đọc state hay gọi
              API nào, và in thông tin khoá: ai giữ, từ lúc nào, đang chạy lệnh gì.
            </p>
            <p>
              B có thể chờ bằng <code>-lock-timeout=5m</code>, hoặc đợi bạn xong rồi chạy lại.
            </p>
          </>
        ),
        log: log.warn('B: Error acquiring the state lock · ConditionalCheckFailedException · Who: ban@laptop · ID 7f3a9c1e'),
      },
      () => {
        s.actB = ['bị chặn: state lock', 'danger'];
        s.hl = ['b', 'lock'];
        s.pkt = { key: 'lkb', at: 'b', layers: [{ text: '✕ lock bận', tone: 'danger' }] };
      },
    );
    r.step(
      {
        title: 'Bạn apply xong, state serial 8, nhả khoá',
        note: (
          <p>
            Máy đổi lên t3.small, state ghi lên S3 với <b>serial 8</b>, item khoá bị xoá.
          </p>
        ),
        log: [log.ok('Bạn: Apply complete! 1 changed'), log.os('Releasing state lock')],
      },
      () => {
        s.aws[2] = { ...res(2, 'ok'), lines: [['t3.small · ami-0abc1111', 'kernel'], ['sg: sg-0a1b2c', 'muted']] };
        s.code.rows[2] = [ADDR[2], 't3.small · ami-0abc1111'];
        s.state = { ...stRows(8), hl: [2] };
        s.lock = ['khoá trống', 'ok'];
        s.actA = ['apply xong (serial 8)', 'ok'];
        s.hl = ['aws2', 'state', 'lock'];
        s.pkt = { key: 'api', at: 'aws2', layers: [{ text: 'ModifyInstance', tone: 'net' }] };
      },
    );
    r.step(
      {
        title: 'B chạy lại với plan cũ: "Saved plan is stale"',
        note: (
          <>
            <p>
              B có file <code>tfplan</code> tạo từ serial 7. Terraform kiểm tra: state đã ở serial 8, nên từ chối apply plan cũ. Plan phải được
              tạo lại trên state mới nhất, nếu không nó có thể hoàn tác thay đổi của bạn.
            </p>
            <p>
              Và vì nhánh của B chưa có thay đổi t3.small (B chưa pull), plan mới của B sẽ đề xuất <b>hạ máy về t3.micro</b>. Khoá chỉ chống ghi đè
              state; nó không chống được hai nhánh code lệch nhau.
            </p>
          </>
        ),
        log: log.warn('B: Error: Saved plan is stale'),
      },
      () => {
        s.actB = ['plan lại: đòi hạ về t3.micro!', 'danger'];
        s.plan = {
          title: 'Plan của B (nhánh cũ): 0 to add, 2 to change',
          rows: [
            ['~', ADDR[1], 'tags.Team: + "media"'],
            ['~', ADDR[2], 'instance_type: t3.small → t3.micro'],
          ],
          hl: [1],
        };
        s.hl = ['b', 'plan'];
        s.pkt = null;
      },
    );
    r.step(
      {
        title: 'Cách làm nhóm: mọi apply đi qua một pipeline',
        note: (
          <>
            <ul>
              <li>Mọi thay đổi qua PR vào nhánh chính; CI chạy plan trên code <b>đã rebase</b>, apply sau khi merge, tuần tự cho mỗi môi trường.</li>
              <li>Công cụ như Atlantis, Terraform Cloud/HCP, Spacelift đăng plan vào PR và khoá theo workspace.</li>
              <li>
                Chia state theo môi trường và theo khối (network, database, app): mỗi state nhỏ hơn, ít người tranh khoá hơn, lỗi ảnh hưởng hẹp hơn.
              </li>
              <li>
                Khoá kẹt do tiến trình bị kill: <code>terraform force-unlock ID</code>, chỉ khi chắc chắn không còn ai chạy.
              </li>
            </ul>
          </>
        ),
        code: T('terraform force-unlock'),
        log: log.ok('B rebase lên main → plan: chỉ thêm tag → apply qua CI'),
      },
      () => {
        s.plan = { title: 'Plan của B sau khi rebase: 0 to add, 1 to change', rows: [['~', ADDR[1], 'tags.Team: + "media"']], hl: [0] };
        s.actB = ['rebase → CI apply', 'ok'];
        s.hl = ['b', 'plan'];
      },
    );
  }

  r.step(
    {
      title: 'Lớn hơn 3 resource: module',
      note: (
        <>
          <p>
            Hạ tầng thật có hàng trăm resource. <b>Module</b> gói một nhóm resource (ví dụ "một Postgres chuẩn của công ty": RDS, subnet group,
            security group, alarm) thành một khối có input/output, dùng lại cho mọi service và mọi môi trường. Thư mục <code>envs/prod</code>,{' '}
            <code>envs/staging</code> gọi cùng module với tham số khác nhau, mỗi môi trường một state riêng.
          </p>
          <p className="muted">
            Ghim version module và provider; đổi tên hay chuyển resource vào module thì dùng khối <code>moved</code> để Terraform không xoá-tạo lại
            (xem tab Giải thích).
          </p>
        </>
      ),
      log: log.app('module "db" { source = "./modules/postgres" }'),
    },
    () => {
      s.pkt = null;
      s.hl = ['code'];
      s.code.hl = [0, 1, 2];
    },
  );

  /* ---------- Tổng kết ---------- */
  const sum: Record<Scn, ReactNode> = {
    first: 'Lần đầu: init → plan (+3) → apply lấy khoá, gọi API theo đồ thị phụ thuộc, ghi ID thật vào state → plan lại "No changes".',
    change: '~ sửa tại chỗ giữ ID, -/+ thay mới đổi ID (và có thể mất dữ liệu); prevent_destroy và đọc plan kỹ là lưới an toàn.',
    drift: 'Sửa tay trên console tạo drift; plan (refresh) phát hiện và đề xuất đưa cloud về đúng code. Quyết định: hoàn tác hoặc sửa code.',
    concurrent: 'Remote state + khoá DynamoDB chống hai apply cùng ghi đè state; plan cũ bị từ chối; quy trình CI tuần tự chống lệch nhánh.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[scn]}</p>
          <p>
            Ba nguồn cần khớp: <b>code</b> (mong muốn), <b>state</b> (Terraform nhớ gì), <b>thực tế</b> (cloud). Đổi <b>kịch bản</b> trong Inputs để
            xem lần đầu apply, thay đổi, drift và apply đồng thời.
          </p>
        </>
      ),
      log: log.ok('code = state = thực tế'),
    },
    () => {
      s.pkt = null;
      s.hl = [];
      s.code.hl = [];
      s.plan.hl = [];
      s.state.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const AWS_X = (i: number) => 12 + i * 312;
const AT: Record<Where, [number, number]> = {
  a: [102, 78],
  b: [102, 168],
  state: [762, 188],
  lock: [762, 240],
  console: [762, 330],
  aws0: [162, 512],
  aws1: [474, 512],
  aws2: [786, 512],
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const scn = String(inputs.scenario ?? 'first');
  const h = (k: string) => s.hl.includes(k);
  const p = s.pkt;
  const resTone = (st: ResSt): Tone => (st === 'drift' ? 'danger' : st === 'busy' ? 'kernel' : st === 'none' ? 'muted' : 'hw');
  return (
    <Stage label="Terraform: code, plan, state, cloud">
      {/* Người chạy */}
      <Box x={12} y={12} w={180} h={84} title="Bạn / CI" sub="terraform CLI" tone="app" active={h('a')}>
        <Label x={12} y={60} size={12} tone={s.actA[1]}>
          {s.actA[0]}
        </Label>
      </Box>
      <Box x={12} y={104} w={180} h={84} title="Đồng nghiệp B" sub="terraform CLI" tone="app" active={h('b')} dim={scn !== 'concurrent'}>
        <Label x={12} y={60} size={12} tone={s.actB[1]}>
          {s.actB[0]}
        </Label>
      </Box>

      <Html x={204} y={12} w={360} h={170}>
        <MiniTable title={s.code.title} tone="app" head={['resource', 'khai báo']} rows={s.code.rows} highlight={s.code.hl} />
      </Html>
      <Html x={12} y={196} w={552} h={160}>
        <MiniTable title={s.plan.title} tone="dns" head={['', 'resource', 'thay đổi']} rows={s.plan.rows} highlight={s.plan.hl} empty="(chưa chạy plan)" />
      </Html>

      <Html x={576} y={12} w={372} h={164}>
        <MiniTable title={s.state.title} tone="kernel" head={['địa chỉ trong code', 'ID thật']} rows={s.state.rows} highlight={s.state.hl} empty="(trống)" />
      </Html>
      <Box x={576} y={200} w={372} h={58} title="DynamoDB lock" tone={s.lock[1] === 'danger' ? 'danger' : 'ok'} active={h('lock')}>
        <Label x={360} y={21} size={13} anchor="end" tone={s.lock[1]}>
          {s.lock[0]}
        </Label>
      </Box>
      <Box x={576} y={268} w={372} h={88} title="AWS Console (sửa tay)" sub="ngoài Terraform" tone="danger" active={h('console')} dim={scn !== 'drift'}>
        <Label x={12} y={62} size={12} tone={s.actC[1]}>
          {s.actC[0]}
        </Label>
      </Box>

      {/* AWS thật */}
      <Label x={12} y={378} size={14} tone="muted">
        AWS ap-southeast-1 (thực tế)
      </Label>
      {s.aws.map((a, i) => (
        <Box
          key={i}
          x={AWS_X(i)}
          y={386}
          w={300}
          h={148}
          title={a.title}
          sub={a.sub}
          tone={resTone(a.st)}
          active={h(`aws${i}`) || a.st === 'drift'}
          dashed={a.st === 'none'}
          dim={a.st === 'none'}
        >
          {a.lines.map(([t, tone], j) => (
            <Label key={j} x={12} y={62 + j * 20} size={12} mono tone={tone}>
              {t}
            </Label>
          ))}
        </Box>
      ))}
      <Wire from={[192, 54]} to={[204, 54]} tone="app" active={h('a') && h('code')} />

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao Infrastructure as Code?</h2>
      <ul>
        <li>
          <b>Lặp lại được</b>: dựng staging giống hệt prod, dựng lại cả hệ thống ở region khác sau thảm hoạ.
        </li>
        <li>
          <b>Review được</b>: thay đổi hạ tầng đi qua pull request như code, có plan cho thấy chính xác cái gì sẽ đổi.
        </li>
        <li>
          <b>Có lịch sử</b>: <code>git log</code> trả lời "ai mở cổng này, khi nào, vì sao".
        </li>
        <li>
          <b>Khai báo</b> (declarative): bạn mô tả đích đến, Terraform tự tính đường đi (tạo, sửa, xoá theo thứ tự phụ thuộc).
        </li>
      </ul>

      <h2>Ba nguồn sự thật và vòng lặp plan/apply</h2>
      <table>
        <thead>
          <tr>
            <th>Nguồn</th>
            <th>Là gì</th>
            <th>Lệch thì sao</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Code (.tf)</td>
            <td>Trạng thái mong muốn</td>
            <td>Plan đề xuất thay đổi cloud cho khớp code</td>
          </tr>
          <tr>
            <td>State</td>
            <td>Ánh xạ địa chỉ trong code ↔ ID thật + thuộc tính lần cuối biết</td>
            <td>Mất state: Terraform "quên" resource, sẽ tạo trùng</td>
          </tr>
          <tr>
            <td>Thực tế (cloud)</td>
            <td>Cái đang chạy</td>
            <td>Drift: refresh phát hiện, plan đề xuất đưa về code</td>
          </tr>
        </tbody>
      </table>
      <p>Ký hiệu trong plan:</p>
      <ul>
        <li>
          <code>+</code> create, <code>-</code> destroy, <code>~</code> update in-place (ID giữ nguyên), <code>-/+</code> destroy rồi create (ID mới,{' '}
          <code># forces replacement</code> chỉ ra thuộc tính gây ra), <code>+/-</code> create trước rồi destroy (khi có{' '}
          <code>create_before_destroy</code>), <code>&lt;=</code> đọc data source.
        </li>
      </ul>

      <h2>State: quy tắc sống còn</h2>
      <ul>
        <li>
          <b>Remote backend</b> (S3, GCS, Azure Blob, Terraform Cloud) cho mọi thứ không phải thử nghiệm cá nhân. Bật mã hoá + versioning.
        </li>
        <li>
          <b>Locking</b>: S3 + DynamoDB (truyền thống); từ Terraform 1.10 S3 hỗ trợ khoá gốc bằng <code>use_lockfile = true</code> và{' '}
          <code>dynamodb_table</code> dần bị thay thế. GCS, Terraform Cloud có khoá sẵn.
        </li>
        <li>
          <b>Không commit state</b>, không chia sẻ state qua Slack. Nó chứa secret dạng rõ.
        </li>
        <li>
          <b>Không sửa tay file state</b>. Dùng <code>terraform state mv/rm</code>, khối <code>moved</code>, <code>import</code>.
        </li>
        <li>
          <b>Chia nhỏ state</b> theo môi trường và tầng (network / data / app). State khổng lồ: plan chậm, khoá tranh chấp, một lỗi ảnh hưởng tất cả.
          Dùng <code>terraform_remote_state</code> hoặc output/SSM để chia sẻ giá trị giữa các state.
        </li>
      </ul>

      <h2>Module: đóng gói và tái sử dụng</h2>
      <pre>
        <code>{`module "db" {
  source         = "./modules/postgres"        # hoặc registry: "terraform-aws-modules/rds/aws"
  # Module local đi theo commit của repo; chỉ module registry mới dùng version.
  name           = "shop-prod"
  instance_class = "db.t4g.medium"
}
output "db_endpoint" { value = module.db.endpoint }

# Đổi tên resource / chuyển vào module mà KHÔNG xoá-tạo lại trên cloud:
moved {
  from = aws_db_instance.main
  to   = module.db.aws_db_instance.this
}`}</code>
      </pre>
      <p>
        Module tốt có input rõ ràng, giá trị mặc định an toàn (mã hoá bật, không public), output đủ dùng, và được ghim version. Đừng bọc mỗi
        resource một module: thêm tầng gián tiếp mà không thêm giá trị.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Không đọc kỹ plan, bỏ qua một dòng <code>-/+</code> trên database hay bucket.</li>
        <li>Đổi tên resource trong code (địa chỉ đổi) → Terraform hiểu là xoá cái cũ, tạo cái mới. Dùng <code>moved</code>.</li>
        <li>Không ghim version provider/module → một ngày đẹp trời plan có thay đổi lạ.</li>
        <li>Apply prod từ laptop với credential admin; không có khoá; state local.</li>
        <li>Secret trong <code>.tfvars</code> commit vào Git, hoặc trong output không đánh dấu <code>sensitive</code>.</li>
        <li>
          Dùng <code>count</code> với danh sách: xoá phần tử giữa làm dịch index, kéo theo replace hàng loạt. Dùng <code>for_each</code> với key
          ổn định.
        </li>
        <li>Sửa tay trên console "chỉ lần này" rồi quên: drift tích tụ, đến ngày apply thì hoàn tác một bản sửa khẩn cấp.</li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Pipeline</b>: PR → fmt/validate/tflint/checkov (quét bảo mật) → plan đăng vào PR → review → merge → apply đúng plan file, tuần tự
          theo môi trường (dev → staging → prod).
        </li>
        <li>
          <b>Quyền</b>: CI dùng role OIDC ngắn hạn, không có access key dài hạn; quyền plan (đọc) và apply (ghi) tách nhau; prod cần phê duyệt.
        </li>
        <li>
          <b>Blast radius</b>: một state hỏng hay một apply sai chỉ nên ảnh hưởng một phần nhỏ. Tách state, tách account theo môi trường.
        </li>
        <li>
          <b>Ranh giới công cụ</b>: Terraform giỏi tài nguyên sống lâu (VPC, DB, cluster, DNS). Thứ thay đổi mỗi lần deploy (image tag của app)
          thường để CI/CD hoặc Helm/Argo CD lo, tránh mỗi deploy là một terraform apply.
        </li>
        <li>
          <b>OpenTofu</b> là bản fork mã nguồn mở của Terraform (sau khi Terraform đổi giấy phép sang BSL), cú pháp tương thích; Pulumi/CDK cho
          phép viết IaC bằng ngôn ngữ lập trình.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>State file dùng để làm gì? Mất state thì sao?</b> Ánh xạ code ↔ ID thật, cache thuộc tính, thứ tự phụ thuộc khi xoá. Mất state:
          Terraform tạo trùng; phải khôi phục từ versioning hoặc import lại từng resource.
        </li>
        <li>
          <b>Hai người apply cùng lúc thì sao?</b> Có khoá: người sau bị từ chối. Không khoá: ghi đè state, resource mồ côi.
        </li>
        <li>
          <b>Ai đó sửa tay trên console?</b> Plan (refresh) phát hiện drift và đề xuất đưa về code; chọn hoàn tác hay cập nhật code; phát hiện
          định kỳ bằng <code>plan -detailed-exitcode</code>.
        </li>
        <li>
          <b>Update in-place và replace khác nhau thế nào?</b> ID giữ nguyên vs xoá-tạo; thuộc tính ForceNew quyết định.
        </li>
        <li>
          <b>Vì sao không commit state?</b> Chứa secret rõ, và Git không có khoá: hai người merge state là hỏng.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`terraform init && terraform plan -out=tfplan
terraform show -json tfplan | jq '.resource_changes[] | {address, actions: .change.actions}'
terraform state list
terraform state show aws_instance.web
terraform graph | dot -Tpng > graph.png        # đồ thị phụ thuộc
terraform plan -refresh-only                   # chỉ xem drift
terraform plan -detailed-exitcode; echo $?     # 0 sạch, 1 lỗi, 2 có thay đổi
aws dynamodb scan --table-name terraform-locks # ai đang giữ khoá?
aws s3api list-object-versions --bucket shop-tfstate --prefix prod/`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/cicd-deploy">CI/CD</a>, <a href="#/lesson/k8s-config-helm">ConfigMap, Secret & Helm</a>,{' '}
        <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'terraform',
  section: 'infra',
  order: 756,
  level: 'Middle',
  title: 'Infrastructure as Code với Terraform',
  short: 'Terraform',
  summary: 'Khai báo hạ tầng bằng code: plan, apply, state file, drift và làm việc nhóm với remote state.',
  code: [
    { name: 'main.tf', lang: 'shell', source: MAIN, caption: 'Hạ tầng mong muốn (HCL) + backend S3' },
    { name: 'terminal.sh', lang: 'shell', source: TERM, caption: 'Các lệnh Terraform' },
    { name: 'state.json', lang: 'text', source: STATE, caption: 'Một phần terraform.tfstate' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'first', label: 'Apply lần đầu: init, plan, apply, state' },
        { value: 'change', label: 'Thay đổi code: update vs replace' },
        { value: 'drift', label: 'Drift: ai đó sửa tay trên console' },
        { value: 'concurrent', label: 'Hai người apply cùng lúc: locking' },
      ],
    },
  ],
  defaults: { scenario: 'first' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Code / người chạy terraform' },
    { tone: 'dns', label: 'Plan (diff)' },
    { tone: 'kernel', label: 'State / thao tác đang chạy' },
    { tone: 'hw', label: 'Tài nguyên thật trên AWS' },
    { tone: 'danger', label: 'Drift / khoá đang giữ / nguy hiểm' },
    { tone: 'ok', label: 'Đồng bộ / khoá trống' },
  ],
};

export default lesson;
