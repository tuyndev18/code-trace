import { stub } from './_stub';

export default stub('deep-pagination', 'capstone', 924, 'Phân trang 20 triệu sản phẩm có lọc và sắp xếp', 'OFFSET 1.000.000 chậm thế nào: keyset, index phủ, đếm ước lượng', 'Trang càng sâu càng chậm vì OFFSET; keyset pagination với cursor, index đúng thứ tự lọc + sắp xếp, COUNT(*) đắt thay bằng ước lượng, dữ liệu thay đổi giữa hai trang.');
