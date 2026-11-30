/** Lộ trình học Networking dành cho Backend Developer: 8 giai đoạn. */
export interface Stage {
  n: number;
  title: string;
  en: string;
  topics: string;
  goal: string;
}

export const NET_STAGES: Stage[] = [
  { n: 1, title: 'Nền tảng mạng', en: 'Network Fundamentals', topics: 'LAN, WAN, NIC, MAC, IP, Subnet', goal: 'Hiểu các máy tính kết nối với nhau thế nào' },
  { n: 2, title: 'Hạ tầng mạng', en: 'Network Infrastructure', topics: 'Switch, Router, Gateway, NAT, DNS, ARP, DHCP', goal: 'Hiểu dữ liệu tìm đường đến đích' },
  { n: 3, title: 'Mô hình mạng', en: 'Network Model', topics: 'OSI, TCP/IP, Encapsulation', goal: 'Hiểu trách nhiệm của từng tầng' },
  { n: 4, title: 'Tầng giao vận', en: 'Transport Layer', topics: 'TCP, UDP, Handshake, ACK, Sequence Number', goal: 'Hiểu cơ chế truyền nhận dữ liệu' },
  { n: 5, title: 'Lập trình socket', en: 'Socket Programming', topics: 'Socket, Port, File Descriptor, Buffer', goal: 'Hiểu ứng dụng giao tiếp với hệ điều hành' },
  { n: 6, title: 'Network I/O', en: 'Network I/O', topics: 'Blocking, Non-blocking, Select, Poll, Epoll', goal: 'Hiểu cách xử lý nhiều connection' },
  { n: 7, title: 'Giao thức ứng dụng', en: 'Application Protocol', topics: 'HTTP, HTTPS, WebSocket, TLS', goal: 'Hiểu giao thức tầng ứng dụng' },
  { n: 8, title: 'Mạng nâng cao', en: 'Advanced Networking', topics: 'Heartbeat, Backpressure, Load Balancing', goal: 'Triển khai hệ thống realtime thực tế' },
];

export const stageOf = (n?: number) => NET_STAGES.find((s) => s.n === n);
