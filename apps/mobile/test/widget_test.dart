import 'package:flutter_test/flutter_test.dart';
import 'package:voxpilot_mobile/core/api.dart';
import 'package:voxpilot_mobile/core/format.dart';

void main() {
  group('format', () {
    test('durations', () {
      expect(fmtDuration(42), '0:42');
      expect(fmtDuration(185), '3:05');
      expect(fmtDuration(3730), '1:02:10');
      expect(fmtDuration(null), '0:00');
    });

    test('names fall back to phone', () {
      expect(fullName({'firstName': 'Olivia', 'lastName': 'M.'}), 'Olivia M.');
      expect(fullName({'phone': '+14155550123'}), '+14155550123');
      expect(initialsOf('Hardik Sanghani'), 'HS');
      expect(humanize('appointment_booked'), 'Appointment booked');
    });
  });

  group('api', () {
    test('builds /api/v1 URLs and drops empty query values', () {
      final api = ApiClient(baseUrl: 'https://example.test/');
      final u = api.uri('/calls', {'page': 2, 'q': '', 'status': null, 'channel': ['phone', 'widget']});
      expect(u.toString(), 'https://example.test/api/v1/calls?page=2&channel=phone%2Cwidget');
    });

    test('parses paged responses', () {
      final p = Paged.from({'items': [{'id': 'a'}], 'total': 30, 'page': 1, 'pageCount': 2}, (j) => j['id']);
      expect(p.items, ['a']);
      expect(p.hasMore, isTrue);
    });
  });
}
