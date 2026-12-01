import { href } from '../router';

export function OptionalWorkspace({ title }: { title: string }) {
  return <section className="page" aria-labelledby="optional-workspace-title">
    <h1 className="page-title" id="optional-workspace-title">{title} chưa sẵn sàng</h1>
    <p className="muted" role="status">Bạn có thể tiếp tục học và luyện tập trong các mục đang hoạt động.</p>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 24 }}>
      <a className="btn is-primary" href={href.practice()}>Bắt đầu luyện tập →</a>
      <a className="btn" href={href.path()}>Lộ trình học</a>
    </div>
  </section>;
}
