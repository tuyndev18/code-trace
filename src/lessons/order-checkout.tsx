import { stub } from './_stub';

export default stub('order-checkout', 'capstone', 925, 'Checkout đơn hàng qua 4 service: kho, thanh toán, đơn, thông báo', 'Timeout giữa chừng, retry, outbox và trạng thái đơn không bao giờ kẹt', 'Gọi đồng bộ chuỗi 4 service: một service chậm làm cả checkout chậm, timeout không biết đã trừ tiền chưa; sửa bằng idempotency key, state machine, outbox, saga bù trừ và job dọn đơn kẹt.');
