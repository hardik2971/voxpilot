import 'dart:async';

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import 'common.dart';

/// Loads one value, shows skeleton / error / content, and supports pull-to-refresh.
class Loader<T> extends StatefulWidget {
  const Loader({super.key, required this.load, required this.builder, this.skeleton});
  final Future<T> Function() load;
  final Widget Function(BuildContext context, T data, Future<void> Function() reload) builder;
  final Widget? skeleton;
  @override
  State<Loader<T>> createState() => LoaderState<T>();
}

class LoaderState<T> extends State<Loader<T>> {
  T? _data;
  Object? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    reload();
  }

  Future<void> reload() async {
    setState(() {
      _loading = _data == null;
      _error = null;
    });
    try {
      final d = await widget.load();
      if (!mounted) return;
      setState(() {
        _data = d;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = _data == null ? e : null;
        _loading = false;
      });
      if (_data != null) context.toast(errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return widget.skeleton ?? const ListSkeleton();
    if (_error != null) return ErrorView(error: _error!, onRetry: reload);
    return RefreshIndicator(onRefresh: reload, color: context.colors.primary, child: widget.builder(context, _data as T, reload));
  }
}

/// Infinite-scrolling list over a paged endpoint, with optional search box and filter chips.
class PagedList<T> extends StatefulWidget {
  const PagedList({
    super.key,
    required this.fetch,
    required this.itemBuilder,
    this.searchHint,
    this.filters,
    this.empty,
    this.header,
    this.separator = 10,
    this.padding = const EdgeInsets.fromLTRB(16, 4, 16, 110),
  });
  final Future<Paged<T>> Function(int page, String search, String? filter) fetch;
  final Widget Function(BuildContext context, T item, int index, VoidCallback refresh) itemBuilder;
  final String? searchHint;
  final List<({String? value, String label})>? filters;
  final Widget? empty;
  final Widget? header;
  final double separator;
  final EdgeInsets padding;
  @override
  State<PagedList<T>> createState() => PagedListState<T>();
}

class PagedListState<T> extends State<PagedList<T>> {
  final _items = <T>[];
  final _scroll = ScrollController();
  int _page = 0;
  int _total = 0;
  bool _hasMore = true;
  bool _loading = false;
  Object? _error;
  String _search = '';
  String? _filter;
  Timer? _debounce;
  int _gen = 0;

  @override
  void initState() {
    super.initState();
    _filter = widget.filters?.first.value;
    _scroll.addListener(() {
      if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 400) _more();
    });
    refresh();
  }

  @override
  void dispose() {
    _scroll.dispose();
    _debounce?.cancel();
    super.dispose();
  }

  Future<void> refresh() async {
    _gen++;
    setState(() {
      _items.clear();
      _page = 0;
      _hasMore = true;
      _error = null;
    });
    await _more(force: true);
  }

  Future<void> _more({bool force = false}) async {
    if ((_loading && !force) || !_hasMore) return;
    final gen = _gen;
    setState(() => _loading = true);
    try {
      final p = await widget.fetch(_page + 1, _search, _filter);
      if (!mounted || gen != _gen) return;
      setState(() {
        _items.addAll(p.items);
        _page = p.page;
        _total = p.total;
        _hasMore = p.hasMore && p.items.isNotEmpty;
        _loading = false;
      });
    } catch (e) {
      if (!mounted || gen != _gen) return;
      setState(() {
        _loading = false;
        if (_items.isEmpty) _error = e;
        _hasMore = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final controls = <Widget>[
      if (widget.searchHint != null)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
          child: TextField(
            onChanged: (v) {
              _debounce?.cancel();
              _debounce = Timer(const Duration(milliseconds: 350), () {
                _search = v.trim();
                refresh();
              });
            },
            textInputAction: TextInputAction.search,
            decoration: InputDecoration(
              hintText: widget.searchHint,
              prefixIcon: const Icon(Icons.search_rounded),
              contentPadding: const EdgeInsets.symmetric(vertical: 12),
            ),
          ),
        ),
      if (widget.filters != null)
        SizedBox(
          height: 44,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            children: [
              for (final f in widget.filters!)
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(f.label),
                    selected: _filter == f.value,
                    showCheckmark: false,
                    selectedColor: context.colors.primary,
                    labelStyle: TextStyle(color: _filter == f.value ? Colors.white : null, fontWeight: FontWeight.w600),
                    onSelected: (_) {
                      _filter = f.value;
                      refresh();
                    },
                  ),
                ),
            ],
          ),
        ),
    ];

    Widget body;
    if (_error != null) {
      body = ErrorView(error: _error!, onRetry: refresh);
    } else if (_items.isEmpty && _loading) {
      body = const ListSkeleton();
    } else if (_items.isEmpty) {
      body = RefreshIndicator(
        onRefresh: refresh,
        child: ListView(children: [const SizedBox(height: 60), widget.empty ?? const EmptyView(icon: Icons.inbox_rounded, title: 'Nothing here yet')]),
      );
    } else {
      body = RefreshIndicator(
        onRefresh: refresh,
        color: context.colors.primary,
        child: ListView.separated(
          controller: _scroll,
          physics: const AlwaysScrollableScrollPhysics(),
          padding: widget.padding,
          itemCount: _items.length + 2,
          separatorBuilder: (_, i) => SizedBox(height: i == 0 ? 0 : widget.separator),
          itemBuilder: (c, i) {
            if (i == 0) {
              return Padding(
                padding: const EdgeInsets.only(bottom: 8, left: 4),
                child: widget.header ?? Text('$_total result${_total == 1 ? '' : 's'}', style: const TextStyle(color: VpColors.ink400, fontSize: 12.5, fontWeight: FontWeight.w600)),
              );
            }
            if (i == _items.length + 1) {
              return _hasMore
                  ? const Padding(padding: EdgeInsets.all(18), child: Center(child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4))))
                  : const SizedBox(height: 8);
            }
            return Reveal(index: (i - 1) % 12, child: widget.itemBuilder(c, _items[i - 1], i - 1, refresh));
          },
        ),
      );
    }
    return Column(children: [...controls, Expanded(child: body)]);
  }
}
