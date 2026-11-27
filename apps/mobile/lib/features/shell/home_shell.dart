import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../calls/calls_screen.dart';
import '../campaigns/campaigns_screen.dart';
import '../dashboard/dashboard_screen.dart';
import '../leads/leads_screen.dart';
import '../more/more_screen.dart';

/// Signed-in app frame: five primary destinations with a native bottom navigation bar.
/// Tabs keep their state (IndexedStack) and are built lazily on first visit.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key});
  static HomeShellState? of(BuildContext context) => context.findAncestorStateOfType<HomeShellState>();
  @override
  State<HomeShell> createState() => HomeShellState();
}

class HomeShellState extends State<HomeShell> {
  int _index = 0;
  final _visited = <int>{0};

  static const _dest = [
    (Icons.space_dashboard_outlined, Icons.space_dashboard_rounded, 'Home'),
    (Icons.call_outlined, Icons.call_rounded, 'Calls'),
    (Icons.local_fire_department_outlined, Icons.local_fire_department_rounded, 'Leads'),
    (Icons.campaign_outlined, Icons.campaign_rounded, 'Campaigns'),
    (Icons.grid_view_outlined, Icons.grid_view_rounded, 'More'),
  ];

  void go(int i) {
    if (i == _index) return;
    HapticFeedback.selectionClick();
    setState(() {
      _index = i;
      _visited.add(i);
    });
  }

  Widget _tab(int i) {
    if (!_visited.contains(i)) return const SizedBox.shrink();
    return switch (i) {
      0 => const DashboardScreen(),
      1 => const CallsScreen(),
      2 => const LeadsScreen(),
      3 => const CampaignsScreen(),
      _ => const MoreScreen(),
    };
  }

  @override
  Widget build(BuildContext context) => PopScope(
        canPop: _index == 0,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) go(0);
        },
        child: Scaffold(
          body: IndexedStack(index: _index, children: List.generate(_dest.length, _tab)),
          bottomNavigationBar: DecoratedBox(
            decoration: BoxDecoration(border: Border(top: BorderSide(color: Theme.of(context).colorScheme.outlineVariant))),
            child: NavigationBar(
              selectedIndex: _index,
              onDestinationSelected: go,
              labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
              destinations: [for (final d in _dest) NavigationDestination(icon: Icon(d.$1), selectedIcon: Icon(d.$2), label: d.$3)],
            ),
          ),
        ),
      );
}
